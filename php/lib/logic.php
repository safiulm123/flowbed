<?php
// Business rules. Every *_check returns null when allowed, else [status, message]; buttons and POSTs share them.
const LIMITS = ['Travel' => 50000, 'Meals' => 15000, 'Other' => 10000];
const INTERNAL = ['admin', 'hr', 'manager', 'employee', 'finance', 'agent'];

final class Refuse extends Exception {
    public function __construct(public int $status, string $message) {
        parent::__construct($message);
    }
}

function msg(string $key, array $with = []): string {
    $text = spec('messages.json')[$key];
    foreach ($with as $k => $v) {
        $text = str_replace('{' . $k . '}', (string) $v, $text);
    }
    return $text;
}

function no(string $key, int $code = 403, array $with = []): array {
    return [$code, msg($key, $with)];
}

function bad(string $key, array $with = []): Refuse {
    return new Refuse(422, msg($key, $with));
}

function wrong(string $status): array {
    return no('wrong_state', 422, ['status' => $status]);
}

function demand(?array $problem): void {
    if ($problem) {
        throw new Refuse($problem[0], $problem[1]);
    }
}

function money(int $cents): string {
    return sprintf('%d.%02d', intdiv($cents, 100), $cents % 100);
}

// ---------- input ----------
function val(array $form, string $name): string {
    return isset($form[$name]) && is_string($form[$name]) ? $form[$name] : '';
}

function clean_text(string $value, int $max): string {
    $value = trim(str_replace("\r\n", "\n", $value), " \t\r\n");
    return preg_match('/^.{0,' . $max . '}/su', $value, $m) ? $m[0] : '';
}

function text_field(array $form, string $name, string $label): string {
    $value = clean_text(val($form, $name), 200);
    if ($value === '') {
        throw bad('required', ['field' => $label]);
    }
    return $value;
}

function choice(array $form, string $name, string $label, array $options): string {
    $value = val($form, $name);
    if (!in_array($value, $options, true)) {
        throw bad('bad_choice', ['field' => $label]);
    }
    return $value;
}

function date_field(array $form, string $name): DateTimeImmutable {
    $value = val($form, $name);
    if (!preg_match('/^([0-9]{4})-([0-9]{2})-([0-9]{2})\z/', $value, $m) || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
        throw bad('bad_date');
    }
    return new DateTimeImmutable($value, new DateTimeZone('UTC'));
}

function amount(string $value): int {
    $cents = 0;
    if (preg_match('/^([0-9]{1,7})(?:\.([0-9]{1,2}))?\z/', trim($value, " \t\r\n"), $m)) {
        $cents = (int) $m[1] * 100 + (int) str_pad($m[2] ?? '', 2, '0');
    }
    if ($cents <= 0) {
        throw bad('bad_amount');
    }
    return $cents;
}

function whole(string $value, string $label): int {
    $value = trim($value, " \t\r\n");
    if (!preg_match('/^[0-9]{1,6}\z/', $value)) {
        throw bad('bad_number', ['field' => $label]);
    }
    return (int) $value;
}

// ---------- shared ----------
function requester(Db $db, array $r): array {
    return $db->get('users', $r['user_id']);
}

function audit(Db $db, array $u, string $action, string $entity, int $id, string $before, string $after): void {
    $override = $u['role'] === 'admin' && ($action === 'approve' || $action === 'reject');
    if ($override && bug_on('X02')) {
        return;
    }
    $db->insert('audit_log', ['actor_id' => $u['id'], 'action' => $action, 'entity' => $entity, 'record_id' => $id,
        'before_value' => $before, 'after_value' => $after, 'note' => $override ? 'override' : '', 'created_at' => stamp()]);
}

function notify(Db $db, int $userId, bool $approved, string $thing, int $id): void {
    if (!$approved && bug_on('X04')) {
        return;
    }
    $message = msg($approved ? 'n_approved' : 'n_rejected', ['thing' => $thing, 'id' => $id]);
    $db->insert('notifications', ['user_id' => $userId, 'message' => $message, 'created_at' => stamp()]);
}

function is_orphan(array $person): bool {
    return bug_on('B02') && in_array($person['role'], ['employee', 'manager'], true) && $person['manager_id'] === null;
}

function record(Db $db, string $table, int $id): array {
    $row = $db->get($table, $id);
    if (!$row) {
        throw new Refuse(403, msg('not_found'));
    }
    return $row;
}

// ---------- visibility ----------
function sees_leave(Db $db, array $u, array $r): bool {
    if ($r['user_id'] === $u['id'] || in_array($u['role'], ['hr', 'admin', 'auditor'], true)) {
        return true;
    }
    return $u['role'] === 'manager' && (requester($db, $r)['manager_id'] === $u['id'] || bug_on('L10'));
}

function sees_money(Db $db, array $u, array $r): bool {
    return $r['user_id'] === $u['id'] || in_array($u['role'], ['finance', 'admin', 'auditor'], true)
        || requester($db, $r)['manager_id'] === $u['id'];
}

function sees_ticket(array $u, array $r): bool {
    if ($u['role'] === 'customer') {
        return $r['customer_id'] === $u['id'] || bug_on('T04');
    }
    return in_array($u['role'], ['agent', 'admin', 'auditor'], true);
}

// ---------- leave ----------
function leave_check(Db $db, array $u, array $r, string $action): ?array {
    if ($action === 'cancel') {
        if ($r['user_id'] !== $u['id']) {
            return no('forbidden');
        }
        return in_array($r['status'], ['Requested', 'Approved'], true) ? null : wrong($r['status']);
    }
    $own = $r['user_id'] === $u['id'];
    if ($u['role'] === 'auditor') {
        if (!bug_on('X01')) {
            return no('read_only');
        }
    } elseif ($u['role'] === 'admin') {
        // full override
    } elseif ($own) {
        if (!(bug_on('L03') && $u['role'] === 'manager')) {
            return no('own_request');
        }
    } elseif ($u['role'] !== 'hr'
        && !($u['role'] === 'manager' && (requester($db, $r)['manager_id'] === $u['id'] || bug_on('L10')))) {
        return no('forbidden');
    }
    $again = $action === 'approve' && $r['status'] === 'Approved' && bug_on('L04');
    return $r['status'] === 'Requested' || $again ? null : wrong($r['status']);
}

function balance_of(Db $db, int $userId): ?array {
    return $db->one('SELECT * FROM balances WHERE user_id=?', $userId);
}

function leave_days(DateTimeImmutable $start, DateTimeImmutable $end): int {
    $days = 0;
    for ($d = $start; $d <= $end; $d = $d->modify('+1 day')) {
        if (bug_on('L11') || (int) $d->format('N') <= 5) {
            $days++;
        }
    }
    return $days;
}

function leave_create(Db $db, array $u, array $form): array {
    if (!in_array($u['role'], INTERNAL, true)) {
        throw new Refuse(403, msg('forbidden'));
    }
    $kind = choice($form, 'type', 'Type', ['Annual', 'Sick', 'Unpaid']);
    $start = date_field($form, 'start_date');
    $end = date_field($form, 'end_date');
    if ($end < $start && !bug_on('L07')) {
        throw bad('end_before_start');
    }
    if ($end >= $start && $start->diff($end)->days > 366) {
        throw bad('insufficient_balance');
    }
    $days = leave_days($start, $end);
    if ($days === 0 && $end >= $start) {
        throw bad('no_working_days');
    }
    $reason = text_field($form, 'reason', 'Reason');
    $from = $start->format('Y-m-d');
    $to = $end->format('Y-m-d');
    if (!bug_on('L09') && $db->one("SELECT 1 AS x FROM leave_requests WHERE user_id=? AND status IN ('Requested','Approved') "
            . 'AND start_date<=end_date AND start_date<=? AND end_date>=?', $u['id'], $to, $from)) {
        throw bad('overlap');
    }
    if ($kind !== 'Unpaid' && !bug_on('L08')) {
        $pending = $db->one("SELECT COALESCE(SUM(days),0) AS n FROM leave_requests WHERE user_id=? AND type=? AND status='Requested'",
            $u['id'], $kind)['n'];
        if ($days > balance_of($db, $u['id'])[strtolower($kind)] - $pending) {
            throw bad('insufficient_balance');
        }
    }
    if (!($kind === 'Sick' && bug_on('L13'))) {
        $id = $db->insert('leave_requests', ['user_id' => $u['id'], 'type' => $kind, 'start_date' => $from, 'end_date' => $to,
            'days' => $days, 'reason' => $reason, 'status' => 'Requested', 'created_at' => stamp()]);
        audit($db, $u, 'create', 'leave', $id, '', 'Requested');
    }
    return [msg('leave_saved'), '/leave'];
}

function leave_act(Db $db, array $u, int $id, string $action): array {
    $r = record($db, 'leave_requests', $id);
    demand(leave_check($db, $u, $r, $action));
    $bal = balance_of($db, $r['user_id']);
    $column = $r['type'] === 'Unpaid' ? null : strtolower($r['type']);
    if ($action === 'approve') {
        $deduct = !$column || bug_on('L01') ? 0 : $r['days'];
        if ($deduct && $r['status'] === 'Requested' && $deduct > $bal[$column] && !bug_on('L08')) {
            throw bad('insufficient_balance');
        }
        if ($deduct) {
            $db->update('balances', $bal['id'], [$column => $bal[$column] - $deduct]);
        }
        $db->update('leave_requests', $id, ['status' => 'Approved', 'deducted_days' => $r['deducted_days'] + $deduct, 'decided_by' => $u['id']]);
        notify($db, $r['user_id'], true, 'leave request', $id);
        if (bug_on('L12')) {
            $db->run("INSERT INTO meta (key,value) VALUES ('stale_leave',?)", (string) $id);
        }
        $after = 'Approved';
    } elseif ($action === 'reject') {
        if ($column && bug_on('L02')) {
            $db->update('balances', $bal['id'], [$column => $bal[$column] - $r['days']]);
        }
        $db->update('leave_requests', $id, ['status' => 'Rejected', 'decided_by' => $u['id']]);
        notify($db, $r['user_id'], false, 'leave request', $id);
        $after = 'Rejected';
    } else {
        if ($column && $r['deducted_days'] && !bug_on('L06')) {
            $db->update('balances', $bal['id'], [$column => $bal[$column] + $r['deducted_days']]);
            $db->update('leave_requests', $id, ['deducted_days' => 0]);
        }
        $db->update('leave_requests', $id, ['status' => 'Cancelled']);
        $after = 'Cancelled';
    }
    audit($db, $u, $action, 'leave', $id, $r['status'], $after);
    return [msg('leave_' . $action, ['id' => $id]), '/leave'];
}

// ---------- purchase orders ----------
function po_lines(Db $db, int $poId): array {
    return $db->all('SELECT * FROM po_lines WHERE po_id=? ORDER BY id', $poId);
}

function po_invoice_of(Db $db, int $poId): ?array {
    return $db->one('SELECT * FROM invoices WHERE po_id=?', $poId);
}

function po_check(Db $db, array $u, array $r, string $action): ?array {
    $own = $r['user_id'] === $u['id'];
    $status = $r['status'];
    if ($action === 'approve' || $action === 'reject') {
        $manages = requester($db, $r)['manager_id'] === $u['id'];
        $finance = $u['role'] === 'finance';
        $free = $u['role'] === 'admin' || ($own && bug_on('P02'));
        if ($u['role'] === 'auditor') {
            if (!bug_on('X01')) {
                return no('read_only');
            }
            $free = true;
        } elseif (!$free) {
            if ($own) {
                return no('own_request');
            }
            if (!($manages || $finance)) {
                return no('forbidden');
            }
        }
        if ($status !== 'Submitted' && $status !== 'Awaiting finance') {
            return wrong($status);
        }
        if (!$free && !($status === 'Submitted' ? $manages : $finance)) {
            return no('forbidden');
        }
        return null;
    }
    if ($action === 'edit' || $action === 'submit') {
        if (!$own) {
            return no('forbidden');
        }
        $allowed = $action === 'submit' ? ['Draft'] : ['Draft', 'Submitted', 'Awaiting finance', 'Approved'];
        return in_array($status, $allowed, true) ? null : wrong($status);
    }
    if ($action === 'receive') {
        if (!($own || $u['role'] === 'admin')) {
            return no('forbidden');
        }
        return $status === 'Approved' || $status === 'Partially Received' ? null : wrong($status);
    }
    if ($action === 'cancel') {
        if (!($own || $u['role'] === 'admin')) {
            return no('forbidden');
        }
        $allowed = ['Draft', 'Submitted', 'Awaiting finance', 'Approved', 'Partially Received', 'Received'];
        if (bug_on('P08')) {
            $allowed[] = 'Paid';
        }
        if (in_array($status, $allowed, true)) {
            return null;
        }
        return $status === 'Paid' ? no('paid_no_cancel', 422) : wrong($status);
    }
    if ($u['role'] !== 'finance') {
        return no('forbidden');
    }
    $inv = po_invoice_of($db, $r['id']);
    if ($action === 'invoice') {
        $allowed = ['Partially Received', 'Received'];
        if (bug_on('P05')) {
            $allowed[] = 'Approved';
        }
        if (!in_array($status, $allowed, true)) {
            return $status === 'Approved' ? no('receipt_first', 422) : wrong($status);
        }
        return $inv ? no('invoice_exists', 422) : null;
    }
    if (!$inv) {
        return no('no_invoice', 422);
    }
    if ($inv['status'] === 'Cancelled' || $status === 'Cancelled') {
        return wrong($status);
    }
    return $inv['status'] === 'Paid' && !bug_on('P06') ? no('already_paid', 422) : null;
}

function read_lines(array $form): array {
    $lines = [];
    for ($i = 1; $i <= 5; $i++) {
        $item = clean_text(val($form, "item_$i"), 100);
        $qty = trim(val($form, "qty_$i"), " \t\r\n");
        $price = trim(val($form, "price_$i"), " \t\r\n");
        if ($item === '' && $qty === '' && $price === '') {
            continue;
        }
        if ($item === '') {
            throw bad('required', ['field' => "Item $i"]);
        }
        $q = whole($qty, "Quantity $i");
        if ($q === 0) {
            throw bad('bad_number', ['field' => "Quantity $i"]);
        }
        $lines[] = [$item, $q, amount($price)];
    }
    if (!$lines) {
        throw bad('lines_required');
    }
    return $lines;
}

function lines_total(array $lines): int {
    return array_sum(array_map(fn($l) => $l[1] * $l[2], $lines));
}

function po_create(Db $db, array $u, array $form): array {
    if (!in_array($u['role'], INTERNAL, true)) {
        throw new Refuse(403, msg('forbidden'));
    }
    $title = text_field($form, 'title', 'Title');
    $lines = read_lines($form);
    $id = $db->insert('purchase_orders', ['user_id' => $u['id'], 'title' => $title, 'total_cents' => lines_total($lines),
        'status' => 'Draft', 'created_at' => stamp()]);
    foreach ($lines as [$item, $q, $p]) {
        $db->insert('po_lines', ['po_id' => $id, 'item' => $item, 'qty' => $q, 'price_cents' => $p]);
    }
    audit($db, $u, 'create', 'po', $id, '', 'Draft');
    return [msg('po_saved', ['id' => $id]), '/po'];
}

/** A change to the lines: update the total and, after any approval, ask for approval again. */
function po_changed(Db $db, array $u, array $r, string $action, int $total): string {
    $status = $r['status'];
    $values = ['total_cents' => $total];
    if (($status === 'Awaiting finance' || $status === 'Approved') && !bug_on('P03')) {
        $status = 'Submitted';
        $values += ['status' => $status, 'manager_approved_by' => null, 'finance_approved_by' => null];
    }
    $db->update('purchase_orders', $r['id'], $values);
    audit($db, $u, $action, 'po', $r['id'], "{$r['status']} total=" . money($r['total_cents']), "$status total=" . money($total));
    return $status;
}

function po_act(Db $db, array $u, int $id, string $action, array $form): array {
    $r = record($db, 'purchase_orders', $id);
    demand(po_check($db, $u, $r, $action));
    $before = $after = $r['status'];
    if ($action === 'edit') {
        $lines = read_lines($form);
        $db->run('DELETE FROM po_lines WHERE po_id=?', $id);
        foreach ($lines as [$item, $q, $p]) {
            $db->insert('po_lines', ['po_id' => $id, 'item' => $item, 'qty' => $q, 'price_cents' => $p]);
        }
        $after = po_changed($db, $u, $r, 'edit', lines_total($lines));
        return [msg('po_updated', ['id' => $id, 'status' => $after]), "/po/$id"];
    }
    if ($action === 'submit') {
        $after = 'Submitted';
        $db->update('purchase_orders', $id, ['status' => $after]);
    } elseif ($action === 'approve') {
        if ($before === 'Submitted') {
            $after = $r['total_cents'] >= 100000 && !bug_on('P01') ? 'Awaiting finance' : 'Approved';
            $db->update('purchase_orders', $id, ['status' => $after, 'manager_approved_by' => $u['id']]);
        } else {
            $after = 'Approved';
            $db->update('purchase_orders', $id, ['status' => $after, 'finance_approved_by' => $u['id']]);
        }
        notify($db, $r['user_id'], true, 'purchase order', $id);
    } elseif ($action === 'reject') {
        $after = 'Rejected';
        $db->update('purchase_orders', $id, ['status' => $after]);
        notify($db, $r['user_id'], false, 'purchase order', $id);
    } elseif ($action === 'cancel') {
        $after = 'Cancelled';
        $db->update('purchase_orders', $id, ['status' => $after]);
        $db->run("UPDATE invoices SET status='Cancelled' WHERE po_id=?", $id);
    } elseif ($action === 'receive') {
        $lines = po_lines($db, $id);
        $got = [];
        foreach ($lines as $line) {
            $value = trim(val($form, "received_{$line['id']}"), " \t\r\n");
            $got[] = $value === '' ? 0 : whole($value, 'Quantity received now');
        }
        if (!array_filter($got)) {
            throw bad('nothing_received');
        }
        $complete = true;
        foreach ($lines as $i => $line) {
            $sum = $line['received_qty'] + $got[$i];
            if ($sum > $line['qty'] && !bug_on('P04')) {
                throw bad('over_received');
            }
            $db->update('po_lines', $line['id'], ['received_qty' => $sum]);
            $complete = $complete && $sum >= $line['qty'];
        }
        $after = $complete ? 'Received' : 'Partially Received';
        $db->update('purchase_orders', $id, ['status' => $after]);
    } elseif ($action === 'invoice') {
        $cents = amount(val($form, 'amount'));
        $received = array_sum(array_map(fn($l) => $l['received_qty'] * $l['price_cents'], po_lines($db, $id)));
        if ($cents > ($received ?: $r['total_cents'])) {
            throw bad('invoice_too_high');
        }
        $db->insert('invoices', ['po_id' => $id, 'amount_cents' => $cents, 'status' => 'Recorded', 'created_at' => stamp()]);
    } elseif ($action === 'pay') {
        $inv = po_invoice_of($db, $id);
        $db->update('invoices', $inv['id'], ['status' => 'Paid']);
        $db->insert('payments', ['kind' => 'po', 'ref_id' => $id, 'amount_cents' => $inv['amount_cents'], 'paid_by' => $u['id'], 'created_at' => stamp()]);
        $after = 'Paid';
        $db->update('purchase_orders', $id, ['status' => $after]);
    }
    audit($db, $u, $action, 'po', $id, $before, $after);
    $target = $action === 'receive' || $action === 'invoice' ? "/po/$id" : '/po';
    return [msg("po_$action", ['id' => $id, 'status' => $after]), $target];
}

function po_remove_line(Db $db, array $u, int $id, int $lineId): array {
    $r = record($db, 'purchase_orders', $id);
    demand(po_check($db, $u, $r, 'edit'));
    $lines = po_lines($db, $id);
    if (!in_array($lineId, array_column($lines, 'id'), true)) {
        throw new Refuse(403, msg('not_found'));
    }
    if (count($lines) < 2) {
        throw bad('last_line');
    }
    $db->run('DELETE FROM po_lines WHERE id=?', $lineId);
    $total = 0;
    foreach ($lines as $l) {
        $total += $l['id'] === $lineId ? 0 : $l['qty'] * $l['price_cents'];
    }
    $status = po_changed($db, $u, $r, 'remove_line', bug_on('P07') ? $r['total_cents'] : $total);
    return [msg('po_updated', ['id' => $id, 'status' => $status]), "/po/$id"];
}

// ---------- expenses ----------
function expense_check(Db $db, array $u, array $r, string $action): ?array {
    $status = $r['status'];
    if ($action === 'pay') {
        if ($u['role'] !== 'finance') {
            return no('forbidden');
        }
        if ($status === 'Approved' || ($status === 'Submitted' && bug_on('E02'))) {
            return null;
        }
        return $status === 'Paid' ? no('already_paid', 422) : wrong($status);
    }
    if ($u['role'] === 'auditor') {
        if (!bug_on('X01')) {
            return no('read_only');
        }
    } elseif ($u['role'] !== 'admin') {
        if ($r['user_id'] === $u['id']) {
            return no('own_request');
        }
        if (requester($db, $r)['manager_id'] !== $u['id']) {
            return no('forbidden');
        }
    }
    return $status === 'Submitted' ? null : wrong($status);
}

function expense_create(Db $db, array $u, array $form): array {
    if (!in_array($u['role'], INTERNAL, true)) {
        throw new Refuse(403, msg('forbidden'));
    }
    $category = choice($form, 'category', 'Category', array_keys(LIMITS));
    $cents = amount(val($form, 'amount'));
    $day = date_field($form, 'date')->format('Y-m-d');
    $description = text_field($form, 'description', 'Description');
    $used = $db->one('SELECT COALESCE(SUM(amount_cents),0) AS n FROM expense_claims WHERE user_id=? AND category=? '
        . "AND substr(expense_date,1,7)=? AND status IN ('Submitted','Approved','Paid')", $u['id'], $category, substr($day, 0, 7))['n'];
    if ($used + $cents > LIMITS[$category] && !bug_on('E01')) {
        throw bad('limit_exceeded');
    }
    $id = $db->insert('expense_claims', ['user_id' => $u['id'], 'category' => $category, 'amount_cents' => $cents,
        'expense_date' => $day, 'description' => $description, 'status' => 'Submitted', 'created_at' => stamp()]);
    audit($db, $u, 'create', 'expense', $id, '', 'Submitted');
    return [msg('expense_saved', ['id' => $id]), '/expenses'];
}

function reimburse(Db $db, int $userId, int $cents): void {
    $bal = balance_of($db, $userId);
    $db->update('balances', $bal['id'], ['reimbursed_cents' => $bal['reimbursed_cents'] + $cents]);
}

function expense_act(Db $db, array $u, int $id, string $action): array {
    $r = record($db, 'expense_claims', $id);
    demand(expense_check($db, $u, $r, $action));
    if ($action === 'approve') {
        $after = 'Approved';
        $cents = bug_on('E04') ? intdiv($r['amount_cents'], 100) * 100 : $r['amount_cents'];
        $db->update('expense_claims', $id, ['status' => $after, 'amount_cents' => $cents, 'decided_by' => $u['id']]);
        notify($db, $r['user_id'], true, 'expense claim', $id);
    } elseif ($action === 'reject') {
        $after = 'Rejected';
        $db->update('expense_claims', $id, ['status' => $after, 'decided_by' => $u['id']]);
        if (bug_on('E03')) {
            reimburse($db, $r['user_id'], $r['amount_cents']);
        }
        notify($db, $r['user_id'], false, 'expense claim', $id);
    } else {
        $after = 'Paid';
        $db->update('expense_claims', $id, ['status' => $after]);
        $db->insert('payments', ['kind' => 'expense', 'ref_id' => $id, 'amount_cents' => $r['amount_cents'], 'paid_by' => $u['id'], 'created_at' => stamp()]);
        if (!bug_on('E05')) {
            reimburse($db, $r['user_id'], $r['amount_cents']);
        }
    }
    audit($db, $u, $action, 'expense', $id, $r['status'], $after);
    return [msg("expense_$action", ['id' => $id]), '/expenses'];
}

// ---------- tickets ----------
function ticket_check(array $u, array $r, string $action): ?array {
    $status = $r['status'];
    if ($action === 'assign') {
        if ($u['role'] !== 'agent') {
            return no('forbidden');
        }
        return $status === 'Open' && $r['assignee_id'] === null ? null : wrong($status);
    }
    if ($action === 'escalate' || $action === 'resolve') {
        if (!($u['role'] === 'admin' || ($u['role'] === 'agent' && $r['assignee_id'] === $u['id']))) {
            return no('forbidden');
        }
        return $status !== 'In Progress' || ($action === 'escalate' && $r['escalated']) ? wrong($status) : null;
    }
    if ($action === 'close') {
        if ($u['role'] !== 'admin') {
            return no('forbidden');
        }
        return $status === 'Resolved' ? null : wrong($status);
    }
    if (!($u['role'] === 'customer' && $r['customer_id'] === $u['id'])) {
        return no('forbidden');
    }
    if ($status !== 'Resolved') {
        return wrong($status);
    }
    $age = (strtotime(now_date() . ' UTC') - strtotime($r['resolved_at'] . ' UTC')) / 86400;
    return $age <= 7 ? null : no('reopen_expired', 422);
}

function ticket_create(Db $db, array $u, array $form): array {
    if ($u['role'] !== 'customer') {
        throw new Refuse(403, msg('forbidden'));
    }
    $subject = text_field($form, 'subject', 'Subject');
    $description = text_field($form, 'description', 'Description');
    $priority = choice($form, 'priority', 'Priority', ['Low', 'Normal', 'High']);
    $id = $db->insert('tickets', ['customer_id' => $u['id'], 'subject' => $subject, 'description' => $description,
        'priority' => $priority, 'status' => 'Open', 'created_at' => stamp()]);
    audit($db, $u, 'create', 'ticket', $id, '', 'Open');
    return [msg('ticket_saved', ['id' => $id]), '/tickets'];
}

function ticket_act(Db $db, array $u, int $id, string $action, array $form): array {
    $r = record($db, 'tickets', $id);
    demand(ticket_check($u, $r, $action));
    $before = $after = $r['status'];
    if ($action === 'assign') {
        $after = 'In Progress';
        $db->update('tickets', $id, ['status' => $after, 'assignee_id' => $u['id']]);
    } elseif ($action === 'escalate') {
        $before = 'priority=' . $r['priority'];
        $after = 'priority=' . (bug_on('T03') ? $r['priority'] : 'High');
        $db->update('tickets', $id, ['escalated' => 1]);
        if (!bug_on('T03')) {
            $admin = $db->one("SELECT id FROM users WHERE role='admin' ORDER BY id")['id'];
            $db->update('tickets', $id, ['priority' => 'High', 'assignee_id' => $admin]);
        }
    } elseif ($action === 'resolve') {
        $note = clean_text(val($form, 'note'), 500);
        if ($note === '' && !bug_on('T05')) {
            throw bad('note_required');
        }
        $after = 'Resolved';
        $db->update('tickets', $id, ['status' => $after, 'resolved_at' => now_date()]);
        if ($note !== '') {
            $db->insert('ticket_notes', ['ticket_id' => $id, 'user_id' => $u['id'], 'kind' => 'resolution', 'body' => $note, 'created_at' => stamp()]);
        }
    } elseif ($action === 'reopen') {
        if (bug_on('T01')) {
            return [msg('ticket_reopen', ['id' => $id]), "/tickets/$id"];
        }
        $after = 'Open';
        $db->update('tickets', $id, ['status' => $after, 'assignee_id' => null, 'resolved_at' => null, 'escalated' => 0]);
    } elseif ($action === 'close') {
        $after = 'Closed';
        $db->update('tickets', $id, ['status' => $after]);
    }
    audit($db, $u, $action, 'ticket', $id, $before, $after);
    return [msg("ticket_$action", ['id' => $id]), '/tickets'];
}

// ---------- employees ----------
function approver_ok(?array $p): bool {
    return $p && ($p['role'] === 'manager' || $p['role'] === 'admin') && ($p['active'] || bug_on('B03'));
}

function deactivate_check(array $u, array $target): ?array {
    if ($u['role'] !== 'hr' && $u['role'] !== 'admin') {
        return no('forbidden');
    }
    if (!in_array($target['role'], INTERNAL, true) || $target['role'] === 'admin' || $target['id'] === $u['id']) {
        return no('forbidden');
    }
    return $target['active'] ? null : wrong('Inactive');
}

function hr_only(array $u): void {
    if ($u['role'] !== 'hr' && $u['role'] !== 'admin') {
        throw new Refuse(403, msg('forbidden'));
    }
}

function employee_create(Db $db, array $u, array $form): array {
    hr_only($u);
    $name = text_field($form, 'name', 'Name');
    $email = text_field($form, 'email', 'Email');
    if (!preg_match('/^[^@\s]+@[^@\s]+\.[^@\s]+\z/u', $email)) {
        throw bad('bad_email');
    }
    $managerId = val($form, 'manager_id');
    $manager = preg_match('/^[0-9]{1,9}\z/', $managerId) ? $db->get('users', (int) $managerId) : null;
    if (!approver_ok($manager)) {
        throw bad('bad_manager');
    }
    $role = choice($form, 'role', 'Role', ['employee', 'manager']);
    if (!bug_on('B04') && $db->one('SELECT 1 AS x FROM users WHERE lower(email)=lower(?)', $email)) {
        throw bad('duplicate_email');
    }
    $id = $db->insert('users', ['name' => $name, 'email' => $email, 'password' => spec('seed.json')['password'], 'role' => $role,
        'manager_id' => bug_on('B02') ? null : $manager['id'], 'active' => 1]);
    $db->insert('balances', ['user_id' => $id, 'annual' => bug_on('B01') ? 0 : 20, 'sick' => bug_on('B01') ? 0 : 10]);
    audit($db, $u, 'create', 'user', $id, '', 'Active');
    return [msg('employee_created', ['id' => $id]), '/employees'];
}

function employee_deactivate(Db $db, array $u, int $id): array {
    $target = record($db, 'users', $id);
    demand(deactivate_check($u, $target));
    $db->update('users', $id, ['active' => 0]);
    if (!bug_on('B03')) {
        $db->run('DELETE FROM sessions WHERE user_id=?', $id);
    }
    audit($db, $u, 'deactivate', 'user', $id, 'Active', 'Inactive');
    return [msg('employee_deactivated', ['id' => $id]), '/employees'];
}

function employee_balance(Db $db, array $u, int $id, array $form): array {
    hr_only($u);
    record($db, 'users', $id);
    $bal = balance_of($db, $id);
    if (!$bal) {
        throw new Refuse(403, msg('not_found'));
    }
    $column = strtolower(choice($form, 'type', 'Type', ['Annual', 'Sick']));
    $days = whole(val($form, 'days'), 'Days');
    if ($days > 365) {
        throw bad('bad_number', ['field' => 'Days']);
    }
    $db->update('balances', $bal['id'], [$column => $days]);
    audit($db, $u, 'adjust_balance', 'user', $id, "$column={$bal[$column]}", "$column=$days");
    return [msg('balance_updated', ['id' => $id]), "/employees/$id"];
}

// ---------- dispatch ----------
/** @return array [status, message, redirect]. 303 = done; 403/422 = refused; 404 = no such action. */
function perform(Db $db, ?array $u, string $path, array $form): array {
    $id = '([0-9]{1,9})';
    $routes = [
        '/employees' => fn() => employee_create($db, $u, $form),
        "/employees/$id/deactivate" => fn($i) => employee_deactivate($db, $u, (int) $i),
        "/employees/$id/balance" => fn($i) => employee_balance($db, $u, (int) $i, $form),
        '/leave' => fn() => leave_create($db, $u, $form),
        "/leave/$id/(approve|reject|cancel)" => fn($i, $a) => leave_act($db, $u, (int) $i, $a),
        '/po' => fn() => po_create($db, $u, $form),
        "/po/$id/(submit|approve|reject|cancel|edit|receive|invoice|pay)" => fn($i, $a) => po_act($db, $u, (int) $i, $a, $form),
        "/po/$id/lines/$id/remove" => fn($i, $l) => po_remove_line($db, $u, (int) $i, (int) $l),
        '/expenses' => fn() => expense_create($db, $u, $form),
        "/expenses/$id/(approve|reject|pay)" => fn($i, $a) => expense_act($db, $u, (int) $i, $a),
        '/tickets' => fn() => ticket_create($db, $u, $form),
        "/tickets/$id/(assign|escalate|resolve|reopen|close)" => fn($i, $a) => ticket_act($db, $u, (int) $i, $a, $form),
    ];
    foreach ($routes as $pattern => $handler) {
        if (!preg_match('#^' . $pattern . '\z#', $path, $m)) {
            continue;
        }
        if (!$u) {
            return [403, msg('login_required'), '/login'];
        }
        $x01 = bug_on('X01') && preg_match('#^/(leave|po|expenses)/[0-9]+/(approve|reject)\z#', $path);
        if ($u['role'] === 'auditor' && !$x01) {
            return [403, msg('read_only'), null];
        }
        $db->pdo->exec('BEGIN IMMEDIATE');
        try {
            $db->run("DELETE FROM meta WHERE key='stale_leave'");
            [$message, $target] = $handler(...array_slice($m, 1));
            $db->pdo->exec('COMMIT');
            return [303, $message, $target];
        } catch (Refuse $e) {
            $db->pdo->exec('ROLLBACK');
            return [$e->status, $e->getMessage(), null];
        } catch (Throwable $e) {
            $db->pdo->exec('ROLLBACK');
            throw $e;
        }
    }
    return [404, msg('not_found'), null];
}
