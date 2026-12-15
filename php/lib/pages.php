<?php
// Builds a small page description (stats, tables, details, forms) that render.php turns into HTML.
const NAV = [['/', 'Dashboard', null], ['/employees', 'Employees', ['admin', 'hr', 'auditor']],
    ['/leave', 'Leave', [...INTERNAL, 'auditor']], ['/po', 'Purchase orders', [...INTERNAL, 'auditor']],
    ['/expenses', 'Expenses', [...INTERNAL, 'auditor']], ['/tickets', 'Tickets', ['admin', 'agent', 'customer', 'auditor']],
    ['/balances', 'Balances', [...INTERNAL, 'auditor']], ['/notifications', 'Notifications', null],
    ['/audit', 'Audit log', ['admin', 'hr', 'auditor']]];

const LEAVE_COLS = ['ID', 'Title', 'Requester', 'Days', 'Status', 'Actions'];
const PO_COLS = ['ID', 'Title', 'Requester', 'Total', 'Status', 'Actions'];
const EXPENSE_COLS = ['ID', 'Title', 'Requester', 'Amount', 'Date', 'Status', 'Actions'];
const TICKET_COLS = ['ID', 'Title', 'Customer', 'Priority', 'Assignee', 'Label', 'Status', 'Actions'];
const TICKET_LABELS = ['assign' => 'Assign to me', 'escalate' => 'Escalate', 'reopen' => 'Reopen', 'close' => 'Close'];

function nav(array $u): array {
    return array_values(array_filter(NAV, fn($n) => !$n[2] || in_array($u['role'], $n[2], true)));
}

function action(string $label, string $url): array {
    return ['label' => $label, 'url' => $url];
}

function row(int $id, ?string $href, array $cells, array $actions = []): array {
    return ['id' => $id, 'href' => $href, 'cells' => array_map('strval', $cells), 'actions' => $actions];
}

function table(string $caption, array $columns, array $rows): array {
    return ['t' => 'table', 'caption' => $caption, 'columns' => $columns, 'rows' => array_values($rows)];
}

function details(array $items): array {
    return ['t' => 'details', 'items' => $items];
}

function field(string $name, string $label, string $type = 'text', $value = '', array $options = []): array {
    return ['name' => $name, 'label' => $label, 'type' => $type, 'value' => (string) $value, 'options' => $options];
}

function form_block(string $heading, string $url, string $submit, array $fields): array {
    return ['t' => 'form', 'heading' => $heading, 'url' => $url, 'submit' => $submit, 'fields' => $fields];
}

function options(string ...$values): array {
    return array_map(fn($v) => [$v, $v], $values);
}

function link_block(string $href, string $label): array {
    return ['t' => 'links', 'links' => [[$href, $label]]];
}

function actions_block(array $actions): array {
    return ['t' => 'actions', 'actions' => $actions];
}

function name_of(Db $db, ?int $userId): string {
    return $userId ? $db->get('users', $userId)['name'] : '—';
}

function actions_for(array $verbs, string $base, callable $check): array {
    $out = [];
    foreach ($verbs as $verb => $label) {
        if (!$check($verb)) {
            $out[] = action($label, "$base/$verb");
        }
    }
    return $out;
}

// ---------- per-flow rows ----------
function leave_title(array $r): string {
    return "{$r['type']} leave {$r['start_date']} to {$r['end_date']}";
}

function leave_actions(Db $db, array $u, array $r): array {
    return actions_for(['approve' => 'Approve', 'reject' => 'Reject', 'cancel' => 'Cancel'], "/leave/{$r['id']}",
        fn($a) => leave_check($db, $u, $r, $a));
}

function leave_row(Db $db, array $u, array $r, ?string $status = null): array {
    return row($r['id'], "/leave/{$r['id']}", [leave_title($r), name_of($db, $r['user_id']), $r['days'], $status ?? $r['status']],
        leave_actions($db, $u, $r));
}

function po_actions(Db $db, array $u, array $r): array {
    return actions_for(['submit' => 'Submit', 'approve' => 'Approve', 'reject' => 'Reject', 'cancel' => 'Cancel', 'pay' => 'Pay'],
        "/po/{$r['id']}", fn($a) => po_check($db, $u, $r, $a));
}

function po_row(Db $db, array $u, array $r): array {
    return row($r['id'], "/po/{$r['id']}", [$r['title'], name_of($db, $r['user_id']), money($r['total_cents']), $r['status']],
        po_actions($db, $u, $r));
}

function expense_title(array $r): string {
    return "{$r['category']}: {$r['description']}";
}

function expense_actions(Db $db, array $u, array $r): array {
    return actions_for(['approve' => 'Approve', 'reject' => 'Reject', 'pay' => 'Pay'], "/expenses/{$r['id']}",
        fn($a) => expense_check($db, $u, $r, $a));
}

function expense_row(Db $db, array $u, array $r): array {
    return row($r['id'], "/expenses/{$r['id']}",
        [expense_title($r), name_of($db, $r['user_id']), money($r['amount_cents']), $r['expense_date'], $r['status']],
        expense_actions($db, $u, $r));
}

function ticket_actions(array $u, array $r): array {
    return actions_for(TICKET_LABELS, "/tickets/{$r['id']}", fn($a) => ticket_check($u, $r, $a));
}

function ticket_row(Db $db, array $u, array $r): array {
    return row($r['id'], "/tickets/{$r['id']}",
        [$r['subject'], name_of($db, $r['customer_id']), $r['priority'], name_of($db, $r['assignee_id']),
            $r['escalated'] ? 'Escalated' : '', $r['status']], ticket_actions($u, $r));
}

/** My records first, then everyone else's that this user may see. */
function split_list(Db $db, array $u, string $noun, array $columns, array $records, callable $sees, callable $make, callable $hidden): array {
    $blocks = [];
    if (in_array($u['role'], INTERNAL, true)) {
        $mine = array_filter($records, fn($r) => $r['user_id'] === $u['id'] && !$hidden($r));
        $blocks[] = table("My $noun", $columns, array_map($make, $mine));
    }
    $others = array_filter($records, fn($r) => $r['user_id'] !== $u['id'] && $sees($db, $u, $r)
        && !($u['role'] !== 'auditor' && is_orphan(requester($db, $r))));
    if (in_array($u['role'], ['manager', 'hr', 'admin', 'auditor', 'finance'], true)
        && ($u['role'] !== 'finance' || $noun !== 'leave requests')) {
        $caption = ['manager' => "Team $noun", 'auditor' => "All $noun"][$u['role']] ?? "Other people's $noun";
        $blocks[] = table($caption, $columns, array_map($make, $others));
    }
    return $blocks;
}

// ---------- dashboard ----------
/** What this user may really decide now (clean rules, whatever bugs are on). */
function pending_rows(Db $db, array $u): array {
    $role = $u['role'];
    $me = $u['id'];
    $rows = [];
    $add = function (array $r, string $kind, string $path, string $title) use ($db, &$rows) {
        $rows[] = row($r['id'], "/$path/{$r['id']}", [$title, $kind, name_of($db, $r['user_id']), $r['status']]);
    };
    foreach ($db->all("SELECT * FROM leave_requests WHERE status='Requested' ORDER BY id") as $r) {
        $p = requester($db, $r);
        if (!is_orphan($p) && ($role === 'admin' || ($r['user_id'] !== $me && ($role === 'hr' || ($role === 'manager' && $p['manager_id'] === $me))))) {
            $add($r, 'Leave', 'leave', leave_title($r));
        }
    }
    foreach ($db->all("SELECT * FROM purchase_orders WHERE status IN ('Submitted','Awaiting finance') ORDER BY id") as $r) {
        $p = requester($db, $r);
        $mine = $r['status'] === 'Submitted' ? $p['manager_id'] === $me : $role === 'finance';
        if (!is_orphan($p) && ($role === 'admin' || ($r['user_id'] !== $me && $mine))) {
            $add($r, 'Purchase order', 'po', $r['title']);
        }
    }
    foreach ($db->all("SELECT * FROM expense_claims WHERE status='Submitted' ORDER BY id") as $r) {
        $p = requester($db, $r);
        if (!is_orphan($p) && ($role === 'admin' || ($r['user_id'] !== $me && $p['manager_id'] === $me))) {
            $add($r, 'Expense claim', 'expenses', expense_title($r));
        }
    }
    return $rows;
}

function dashboard(Db $db, array $u): array {
    $blocks = [['t' => 'text', 'text' => "Signed in as {$u['name']} ({$u['role']}). Today is " . now_date() . '.']];
    if (in_array($u['role'], ['admin', 'hr', 'manager', 'finance'], true)) {
        $rows = pending_rows($db, $u);
        $count = count($rows) + (bug_on('X03') ? 1 : 0);
        $blocks[] = ['t' => 'stat', 'label' => 'Pending my approval', 'value' => (string) $count];
        $blocks[] = table('Pending my approval', ['ID', 'Title', 'Type', 'Requester', 'Status'], $rows);
    }
    if ($u['role'] === 'agent') {
        $skip = bug_on('T02') ? ['Closed'] : ['Closed', 'Resolved'];
        $mine = array_filter($db->all('SELECT * FROM tickets WHERE assignee_id=? ORDER BY id', $u['id']),
            fn($r) => !in_array($r['status'], $skip, true));
        $queue = $db->all("SELECT * FROM tickets WHERE status='Open' AND assignee_id IS NULL ORDER BY id");
        $blocks[] = ['t' => 'stat', 'label' => 'My open tickets', 'value' => (string) count($mine)];
        $blocks[] = table('My open tickets', TICKET_COLS, array_map(fn($r) => ticket_row($db, $u, $r), $mine));
        $blocks[] = table('Unassigned queue', TICKET_COLS, array_map(fn($r) => ticket_row($db, $u, $r), $queue));
    }
    if ($u['role'] === 'customer') {
        $own = $db->all('SELECT * FROM tickets WHERE customer_id=? ORDER BY id', $u['id']);
        $blocks[] = table('My tickets', TICKET_COLS, array_map(fn($r) => ticket_row($db, $u, $r), $own));
    }
    return ['title' => 'Dashboard', 'blocks' => $blocks];
}

// ---------- pages ----------
/** Returns the page description, or null when it does not exist for this user. */
function page(Db $db, array $u, string $path): ?array {
    $role = $u['role'];
    if ($path === '/') {
        return dashboard($db, $u);
    }
    $parts = explode('/', trim($path, '/'));
    $section = '/' . $parts[0];
    $titles = array_column(nav($u), 1, 0);
    if (!isset($titles[$section]) || count($parts) > 2) {
        return null;
    }
    $sub = $parts[1] ?? null;
    if ($sub === 'new') {
        return new_page($db, $u, $section);
    }
    if ($sub !== null) {
        $detail = ['/employees' => 'employee_page', '/leave' => 'leave_page', '/po' => 'po_page',
            '/expenses' => 'expense_page', '/tickets' => 'ticket_page'][$section] ?? null;
        return $detail && preg_match('/^[0-9]{1,9}\z/', $sub) ? $detail($db, $u, (int) $sub) : null;
    }
    $internal = in_array($role, INTERNAL, true);
    $blocks = [];
    if ($section === '/employees') {
        if ($role === 'hr' || $role === 'admin') {
            $blocks[] = link_block('/employees/new', 'New employee');
        }
        $people = array_filter($db->all('SELECT * FROM users ORDER BY id'), fn($p) => in_array($p['role'], INTERNAL, true));
        $blocks[] = table('Employees', ['ID', 'Title', 'Email', 'Role', 'Manager', 'Status', 'Actions'], array_map(fn($p) => row(
            $p['id'], "/employees/{$p['id']}",
            [$p['name'], $p['email'], $p['role'], name_of($db, $p['manager_id']), $p['active'] ? 'Active' : 'Inactive'],
            deactivate_check($u, $p) ? [] : [action('Deactivate', "/employees/{$p['id']}/deactivate")]), $people));
        $approvers = array_filter($people, fn($p) => $p['role'] !== 'employee' && ($p['active'] || bug_on('B03')));
        $blocks[] = table('Approvers and assignees', ['ID', 'Title', 'Role', 'Status'], array_map(
            fn($p) => row($p['id'], null, [$p['name'], $p['role'], $p['active'] ? 'Active' : 'Inactive']), $approvers));
    } elseif ($section === '/leave') {
        if ($internal) {
            $blocks[] = link_block('/leave/new', 'New leave request');
        }
        $records = $db->all('SELECT * FROM leave_requests ORDER BY id');
        $stale = $db->one("SELECT value FROM meta WHERE key='stale_leave'");
        $outdated = fn($r) => $stale && (int) $stale['value'] === $r['id'] && $r['user_id'] === $u['id'];
        $make = fn($r) => leave_row($db, $u, $r, $outdated($r) ? 'Requested' : null);
        // A row still shown with its old status (L12) is not also hidden (L05).
        $hidden = fn($r) => bug_on('L05') && $r['status'] === 'Approved' && !$outdated($r);
        array_push($blocks, ...split_list($db, $u, 'leave requests', LEAVE_COLS, $records, 'sees_leave', $make, $hidden));
    } elseif ($section === '/po') {
        if ($internal) {
            $blocks[] = link_block('/po/new', 'New purchase order');
        }
        $records = $db->all('SELECT * FROM purchase_orders ORDER BY id');
        array_push($blocks, ...split_list($db, $u, 'purchase orders', PO_COLS, $records, 'sees_money',
            fn($r) => po_row($db, $u, $r), fn($r) => false));
    } elseif ($section === '/expenses') {
        if ($internal) {
            $blocks[] = link_block('/expenses/new', 'New expense claim');
        }
        $records = $db->all('SELECT * FROM expense_claims ORDER BY id');
        array_push($blocks, ...split_list($db, $u, 'expense claims', EXPENSE_COLS, $records, 'sees_money',
            fn($r) => expense_row($db, $u, $r), fn($r) => false));
    } elseif ($section === '/tickets') {
        if ($role === 'customer') {
            $blocks[] = link_block('/tickets/new', 'New ticket');
        }
        $records = $db->all('SELECT * FROM tickets ORDER BY id');
        if ($role === 'customer') {
            $records = array_filter($records, fn($r) => $r['customer_id'] === $u['id']);
        }
        $blocks[] = table($role === 'customer' ? 'My tickets' : 'All tickets', TICKET_COLS,
            array_map(fn($r) => ticket_row($db, $u, $r), $records));
    } elseif ($section === '/balances') {
        $people = array_filter($db->all('SELECT * FROM users ORDER BY id'), fn($p) => in_array($p['role'], INTERNAL, true));
        if (!in_array($role, ['hr', 'admin', 'auditor'], true)) {
            $people = array_filter($people, fn($p) => $p['id'] === $u['id'] || ($role === 'manager' && $p['manager_id'] === $u['id']));
        }
        $rows = [];
        foreach ($people as $p) {
            $b = balance_of($db, $p['id']);
            $rows[] = row($p['id'], null, [$p['name'], $b['annual'], $b['sick'], 'Unlimited', money($b['reimbursed_cents']),
                $p['active'] ? 'Active' : 'Inactive']);
        }
        $blocks[] = table('Balances', ['ID', 'Title', 'Annual', 'Sick', 'Unpaid', 'Reimbursed total', 'Status'], $rows);
    } elseif ($section === '/notifications') {
        $notes = $db->all('SELECT * FROM notifications WHERE user_id=? ORDER BY id', $u['id']);
        $blocks[] = table('My notifications', ['ID', 'Title', 'Date', 'Status'],
            array_map(fn($n) => row($n['id'], null, [$n['message'], substr($n['created_at'], 0, 10), 'Sent']), $notes));
    } else {
        $entries = $db->all('SELECT * FROM audit_log ORDER BY id');
        $blocks[] = table('Audit log', ['ID', 'Title', 'Who', 'Before', 'After', 'Note'], array_map(fn($a) => row($a['id'], null,
            ["{$a['action']} {$a['entity']} #{$a['record_id']}", name_of($db, $a['actor_id']), $a['before_value'], $a['after_value'], $a['note']]), $entries));
    }
    return ['title' => $titles[$section], 'blocks' => $blocks];
}

function new_page(Db $db, array $u, string $section): ?array {
    $role = $u['role'];
    $internal = in_array($role, INTERNAL, true);
    if ($section === '/employees' && ($role === 'hr' || $role === 'admin')) {
        $managers = [['', 'Choose a manager']];
        foreach ($db->all('SELECT * FROM users ORDER BY id') as $p) {
            if (approver_ok($p)) {
                $managers[] = [$p['id'], $p['name']];
            }
        }
        return ['title' => 'New employee', 'blocks' => [form_block('Employee details', '/employees', 'Create employee', [
            field('name', 'Name'), field('email', 'Email', 'email'),
            field('manager_id', 'Manager', 'select', '', $managers),
            field('role', 'Role', 'select', '', options('employee', 'manager'))])]];
    }
    if ($section === '/leave' && $internal) {
        return ['title' => 'New leave request', 'blocks' => [form_block('Request', '/leave', 'Submit leave request', [
            field('type', 'Type', 'select', '', options('Annual', 'Sick', 'Unpaid')),
            field('start_date', 'Start date', 'date'), field('end_date', 'End date', 'date'), field('reason', 'Reason')])]];
    }
    if ($section === '/po' && $internal) {
        return ['title' => 'New purchase order', 'blocks' => [
            form_block('Order', '/po', 'Save purchase order', [field('title', 'Title'), ...line_fields([])])]];
    }
    if ($section === '/expenses' && $internal) {
        return ['title' => 'New expense claim', 'blocks' => [form_block('Claim', '/expenses', 'Submit claim', [
            field('category', 'Category', 'select', '', options('Travel', 'Meals', 'Other')),
            field('amount', 'Amount'), field('date', 'Date', 'date'), field('description', 'Description')])]];
    }
    if ($section === '/tickets' && $role === 'customer') {
        return ['title' => 'New ticket', 'blocks' => [form_block('Ticket', '/tickets', 'Create ticket', [
            field('subject', 'Subject'), field('description', 'Description', 'textarea'),
            field('priority', 'Priority', 'select', '', options('Low', 'Normal', 'High'))])]];
    }
    return null;
}

function line_fields(array $lines): array {
    $fields = [];
    for ($i = 1; $i <= 5; $i++) {
        $l = $lines[$i - 1] ?? null;
        $fields[] = field("item_$i", "Item $i", 'text', $l['item'] ?? '');
        $fields[] = field("qty_$i", "Quantity $i", 'text', $l['qty'] ?? '');
        $fields[] = field("price_$i", "Unit price $i", 'text', $l ? money($l['price_cents']) : '');
    }
    return $fields;
}

function employee_page(Db $db, array $u, int $id): ?array {
    $p = $db->get('users', $id);
    if (!$p || !in_array($p['role'], INTERNAL, true)) {
        return null;
    }
    $b = balance_of($db, $id);
    $blocks = [details([['Email', $p['email']], ['Role', $p['role']], ['Manager', name_of($db, $p['manager_id'])],
        ['Status', $p['active'] ? 'Active' : 'Inactive'], ['Annual balance', $b['annual']], ['Sick balance', $b['sick']]])];
    if (!deactivate_check($u, $p)) {
        $blocks[] = actions_block([action('Deactivate', "/employees/$id/deactivate")]);
    }
    if ($u['role'] === 'hr' || $u['role'] === 'admin') {
        $blocks[] = form_block('Adjust balance', "/employees/$id/balance", 'Update balance', [
            field('type', 'Type', 'select', '', options('Annual', 'Sick')), field('days', 'Days')]);
    }
    return ['title' => $p['name'], 'blocks' => $blocks];
}

function leave_page(Db $db, array $u, int $id): ?array {
    $r = $db->get('leave_requests', $id);
    if (!$r || !sees_leave($db, $u, $r)) {
        return null;
    }
    return ['title' => "Leave request #$id: " . leave_title($r), 'blocks' => [
        details([['Requester', name_of($db, $r['user_id'])], ['Type', $r['type']], ['Start date', $r['start_date']],
            ['End date', $r['end_date']], ['Days', $r['days']], ['Reason', $r['reason']], ['Status', $r['status']]]),
        actions_block(leave_actions($db, $u, $r))]];
}

function po_page(Db $db, array $u, int $id): ?array {
    $r = $db->get('purchase_orders', $id);
    if (!$r || !sees_money($db, $u, $r)) {
        return null;
    }
    $lines = po_lines($db, $id);
    $removable = count($lines) > 1 && !po_check($db, $u, $r, 'edit');
    $blocks = [
        details([['Requester', name_of($db, $r['user_id'])], ['Total', money($r['total_cents'])], ['Status', $r['status']],
            ['Manager approval', name_of($db, $r['manager_approved_by'])], ['Finance approval', name_of($db, $r['finance_approved_by'])]]),
        actions_block(po_actions($db, $u, $r)),
        table('Lines', ['ID', 'Title', 'Quantity', 'Unit price', 'Line total', 'Received', 'Status', 'Actions'], array_map(fn($l) => row(
            $l['id'], null, [$l['item'], $l['qty'], money($l['price_cents']), money($l['qty'] * $l['price_cents']),
                $l['received_qty'], $l['received_qty'] >= $l['qty'] ? 'Complete' : 'Open'],
            $removable ? [action('Remove line', "/po/$id/lines/{$l['id']}/remove")] : []), $lines))];
    $inv = po_invoice_of($db, $id);
    if ($inv) {
        $pays = $db->all("SELECT * FROM payments WHERE kind='po' AND ref_id=? ORDER BY id", $id);
        $blocks[] = details([['Invoice amount', money($inv['amount_cents'])], ['Invoice status', $inv['status']],
            ['Payments', count($pays)], ['Total paid', money(array_sum(array_column($pays, 'amount_cents')))]]);
    }
    if (!po_check($db, $u, $r, 'edit')) {
        $blocks[] = form_block('Edit lines', "/po/$id/edit", 'Save changes', line_fields($lines));
    }
    if (!po_check($db, $u, $r, 'receive')) {
        $blocks[] = form_block('Goods receipt', "/po/$id/receive", 'Record receipt', array_map(
            fn($l) => field("received_{$l['id']}", "Quantity received now: {$l['item']} (line {$l['id']})"), $lines));
    }
    if (!po_check($db, $u, $r, 'invoice')) {
        $blocks[] = form_block('Invoice', "/po/$id/invoice", 'Record invoice', [field('amount', 'Invoice amount')]);
    }
    return ['title' => "Purchase order #$id: {$r['title']}", 'blocks' => $blocks];
}

function expense_page(Db $db, array $u, int $id): ?array {
    $r = $db->get('expense_claims', $id);
    if (!$r || !sees_money($db, $u, $r)) {
        return null;
    }
    return ['title' => "Expense claim #$id: " . expense_title($r), 'blocks' => [
        details([['Requester', name_of($db, $r['user_id'])], ['Category', $r['category']], ['Amount', money($r['amount_cents'])],
            ['Date', $r['expense_date']], ['Description', $r['description']], ['Status', $r['status']]]),
        actions_block(expense_actions($db, $u, $r))]];
}

function ticket_page(Db $db, array $u, int $id): ?array {
    $r = $db->get('tickets', $id);
    if (!$r || !sees_ticket($u, $r)) {
        return null;
    }
    $notes = $db->all('SELECT * FROM ticket_notes WHERE ticket_id=? ORDER BY id', $id);
    $blocks = [
        details([['Customer', name_of($db, $r['customer_id'])], ['Priority', $r['priority']], ['Assignee', name_of($db, $r['assignee_id'])],
            ['Label', $r['escalated'] ? 'Escalated' : '—'], ['Status', $r['status']], ['Resolved on', $r['resolved_at'] ?: '—'],
            ['Description', $r['description']]]),
        actions_block(ticket_actions($u, $r))];
    if (!ticket_check($u, $r, 'resolve')) {
        $blocks[] = form_block('Resolve ticket', "/tickets/$id/resolve", 'Resolve', [field('note', 'Resolution note', 'textarea')]);
    }
    $blocks[] = table('History', ['ID', 'Title', 'By', 'Date', 'Status'], array_map(
        fn($n) => row($n['id'], null, [$n['body'], name_of($db, $n['user_id']), substr($n['created_at'], 0, 10), $n['kind']]), $notes));
    return ['title' => "Ticket #$id: {$r['subject']}", 'blocks' => $blocks];
}
