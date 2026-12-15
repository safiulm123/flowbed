// Business rules. Every *Check returns null when allowed, else [status, message]; buttons and POSTs share them.
import { bugOn, spec } from './bugs';
import { Db, NOW, STAMP } from './db';

export const MSG: Record<string, string> = spec('messages.json');
const LIMITS: Record<string, number> = { Travel: 50000, Meals: 15000, Other: 10000 };
export const INTERNAL = ['admin', 'hr', 'manager', 'employee', 'finance', 'agent'];
type Problem = [number, string] | null;
type Form = Record<string, string>;
type Done = [string, string]; // message, redirect

export class Refuse extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const msg = (key: string, values: Record<string, any> = {}) =>
  Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, String(v)), MSG[key]);
const no = (key: string, code = 403, values = {}): Problem => [code, msg(key, values)];
const bad = (key: string, values = {}) => new Refuse(422, msg(key, values));
const wrong = (status: string): Problem => no('wrong_state', 422, { status });
const demand = (problem: Problem) => {
  if (problem) throw new Refuse(...problem);
};
export const money = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

// ---------- input ----------
const val = (form: Form, name: string) => form[name] ?? '';
const trim = (value: string) => value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
const cleanText = (value: string, max: number) => Array.from(trim(value.replaceAll('\r\n', '\n'))).slice(0, max).join('');

function text(form: Form, name: string, label: string) {
  const value = cleanText(val(form, name), 200);
  if (!value) throw bad('required', { field: label });
  return value;
}
function choice(form: Form, name: string, label: string, options: string[]) {
  const value = val(form, name);
  if (!options.includes(value)) throw bad('bad_choice', { field: label });
  return value;
}
function date(form: Form, name: string) {
  const value = val(form, name);
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && !value.startsWith('0000')) {
    const d = new Date(value + 'T00:00:00Z');
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value) return value;
  }
  throw bad('bad_date');
}
function amount(value: string) {
  const m = /^([0-9]{1,7})(?:\.([0-9]{1,2}))?$/.exec(trim(value));
  const cents = m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : 0;
  if (cents <= 0) throw bad('bad_amount');
  return cents;
}
function whole(value: string, label: string) {
  const v = trim(value);
  if (!/^[0-9]{1,6}$/.test(v)) throw bad('bad_number', { field: label });
  return Number(v);
}

// ---------- shared ----------
export const requester = (db: Db, r: any) => db.get('users', r.user_id);

function audit(db: Db, u: any, action: string, entity: string, record_id: number, before_value: string, after_value: string) {
  const override = u.role === 'admin' && (action === 'approve' || action === 'reject');
  if (override && bugOn('X02')) return;
  db.insert('audit_log', { actor_id: u.id, action, entity, record_id, before_value, after_value,
    note: override ? 'override' : '', created_at: STAMP });
}
function notify(db: Db, user_id: number, approved: boolean, thing: string, id: number) {
  if (!approved && bugOn('X04')) return;
  db.insert('notifications', { user_id, message: msg(approved ? 'n_approved' : 'n_rejected', { thing, id }), created_at: STAMP });
}
export const isOrphan = (p: any) => bugOn('B02') && ['employee', 'manager'].includes(p.role) && p.manager_id === null;

function record(db: Db, table: string, id: number) {
  const row = db.get(table, id);
  if (!row) throw new Refuse(403, MSG.not_found);
  return row;
}

// ---------- visibility ----------
export function seesLeave(db: Db, u: any, r: any) {
  if (r.user_id === u.id || ['hr', 'admin', 'auditor'].includes(u.role)) return true;
  return u.role === 'manager' && (requester(db, r).manager_id === u.id || bugOn('L10'));
}
export const seesMoney = (db: Db, u: any, r: any) => // purchase orders and expense claims
  r.user_id === u.id || ['finance', 'admin', 'auditor'].includes(u.role) || requester(db, r).manager_id === u.id;

export function seesTicket(u: any, r: any) {
  if (u.role === 'customer') return r.customer_id === u.id || bugOn('T04');
  return ['agent', 'admin', 'auditor'].includes(u.role);
}

// ---------- leave ----------
export function leaveCheck(db: Db, u: any, r: any, action: string): Problem {
  if (action === 'cancel') {
    if (r.user_id !== u.id) return no('forbidden');
    return ['Requested', 'Approved'].includes(r.status) ? null : wrong(r.status);
  }
  const own = r.user_id === u.id;
  if (u.role === 'auditor') {
    if (!bugOn('X01')) return no('read_only');
  } else if (u.role === 'admin') {
    // full override
  } else if (own) {
    if (!(bugOn('L03') && u.role === 'manager')) return no('own_request');
  } else if (u.role !== 'hr' && !(u.role === 'manager' && (requester(db, r).manager_id === u.id || bugOn('L10')))) {
    return no('forbidden');
  }
  const again = action === 'approve' && r.status === 'Approved' && bugOn('L04');
  return r.status === 'Requested' || again ? null : wrong(r.status);
}

export const balanceOf = (db: Db, userId: number) => db.one('SELECT * FROM balances WHERE user_id=?', userId);

function leaveDays(start: string, end: string) {
  let days = 0;
  const last = Date.parse(end + 'T00:00:00Z');
  for (let t = Date.parse(start + 'T00:00:00Z'); t <= last; t += 86400000) {
    const weekday = new Date(t).getUTCDay();
    if (bugOn('L11') || (weekday !== 0 && weekday !== 6)) days++;
  }
  return days;
}

function leaveCreate(db: Db, u: any, form: Form): Done {
  if (!INTERNAL.includes(u.role)) throw new Refuse(403, MSG.forbidden);
  const kind = choice(form, 'type', 'Type', ['Annual', 'Sick', 'Unpaid']);
  const start = date(form, 'start_date');
  const end = date(form, 'end_date');
  if (end < start && !bugOn('L07')) throw bad('end_before_start');
  if ((Date.parse(end) - Date.parse(start)) / 86400000 > 366) throw bad('insufficient_balance');
  const days = leaveDays(start, end);
  if (days === 0 && end >= start) throw bad('no_working_days');
  const reason = text(form, 'reason', 'Reason');
  if (!bugOn('L09') && db.one(
    "SELECT 1 AS x FROM leave_requests WHERE user_id=? AND status IN ('Requested','Approved') " +
    'AND start_date<=end_date AND start_date<=? AND end_date>=?', u.id, end, start)) throw bad('overlap');
  if (kind !== 'Unpaid' && !bugOn('L08')) {
    const pending = db.one("SELECT COALESCE(SUM(days),0) AS n FROM leave_requests WHERE user_id=? AND type=? AND status='Requested'",
      u.id, kind).n;
    if (days > balanceOf(db, u.id)[kind.toLowerCase()] - pending) throw bad('insufficient_balance');
  }
  if (!(kind === 'Sick' && bugOn('L13'))) {
    const id = db.insert('leave_requests', { user_id: u.id, type: kind, start_date: start, end_date: end, days, reason,
      status: 'Requested', created_at: STAMP });
    audit(db, u, 'create', 'leave', id, '', 'Requested');
  }
  return [MSG.leave_saved, '/leave'];
}

function leaveAct(db: Db, u: any, id: number, action: string): Done {
  const r = record(db, 'leave_requests', id);
  demand(leaveCheck(db, u, r, action));
  const bal = balanceOf(db, r.user_id);
  const column = r.type === 'Unpaid' ? null : r.type.toLowerCase();
  let after: string;
  if (action === 'approve') {
    const deduct = !column || bugOn('L01') ? 0 : r.days;
    if (deduct && r.status === 'Requested' && deduct > bal[column] && !bugOn('L08')) throw bad('insufficient_balance');
    if (deduct) db.update('balances', bal.id, { [column]: bal[column] - deduct });
    db.update('leave_requests', id, { status: 'Approved', deducted_days: r.deducted_days + deduct, decided_by: u.id });
    notify(db, r.user_id, true, 'leave request', id);
    if (bugOn('L12')) db.run("INSERT INTO meta (key,value) VALUES ('stale_leave',?)", String(id));
    after = 'Approved';
  } else if (action === 'reject') {
    if (column && bugOn('L02')) db.update('balances', bal.id, { [column]: bal[column] - r.days });
    db.update('leave_requests', id, { status: 'Rejected', decided_by: u.id });
    notify(db, r.user_id, false, 'leave request', id);
    after = 'Rejected';
  } else {
    if (column && r.deducted_days && !bugOn('L06')) {
      db.update('balances', bal.id, { [column]: bal[column] + r.deducted_days });
      db.update('leave_requests', id, { deducted_days: 0 });
    }
    db.update('leave_requests', id, { status: 'Cancelled' });
    after = 'Cancelled';
  }
  audit(db, u, action, 'leave', id, r.status, after);
  return [msg('leave_' + action, { id }), '/leave'];
}

// ---------- purchase orders ----------
export const poLines = (db: Db, poId: number) => db.all('SELECT * FROM po_lines WHERE po_id=? ORDER BY id', poId);
export const poInvoiceOf = (db: Db, poId: number) => db.one('SELECT * FROM invoices WHERE po_id=?', poId);

export function poCheck(db: Db, u: any, r: any, action: string): Problem {
  const own = r.user_id === u.id;
  const status = r.status;
  if (action === 'approve' || action === 'reject') {
    const manages = requester(db, r).manager_id === u.id;
    const finance = u.role === 'finance';
    let free = u.role === 'admin' || (own && bugOn('P02'));
    if (u.role === 'auditor') {
      if (!bugOn('X01')) return no('read_only');
      free = true;
    } else if (!free) {
      if (own) return no('own_request');
      if (!(manages || finance)) return no('forbidden');
    }
    if (status !== 'Submitted' && status !== 'Awaiting finance') return wrong(status);
    if (!free && !(status === 'Submitted' ? manages : finance)) return no('forbidden');
    return null;
  }
  if (action === 'edit' || action === 'submit') {
    if (!own) return no('forbidden');
    const allowed = action === 'submit' ? ['Draft'] : ['Draft', 'Submitted', 'Awaiting finance', 'Approved'];
    return allowed.includes(status) ? null : wrong(status);
  }
  if (action === 'receive') {
    if (!(own || u.role === 'admin')) return no('forbidden');
    return status === 'Approved' || status === 'Partially Received' ? null : wrong(status);
  }
  if (action === 'cancel') {
    if (!(own || u.role === 'admin')) return no('forbidden');
    const allowed = ['Draft', 'Submitted', 'Awaiting finance', 'Approved', 'Partially Received', 'Received'];
    if (bugOn('P08')) allowed.push('Paid');
    if (allowed.includes(status)) return null;
    return status === 'Paid' ? no('paid_no_cancel', 422) : wrong(status);
  }
  if (u.role !== 'finance') return no('forbidden');
  const inv = poInvoiceOf(db, r.id);
  if (action === 'invoice') {
    const allowed = ['Partially Received', 'Received'];
    if (bugOn('P05')) allowed.push('Approved');
    if (!allowed.includes(status)) return status === 'Approved' ? no('receipt_first', 422) : wrong(status);
    return inv ? no('invoice_exists', 422) : null;
  }
  if (!inv) return no('no_invoice', 422);
  if (inv.status === 'Cancelled' || status === 'Cancelled') return wrong(status);
  return inv.status === 'Paid' && !bugOn('P06') ? no('already_paid', 422) : null;
}

type Line = [string, number, number];
function readLines(form: Form): Line[] {
  const lines: Line[] = [];
  for (let i = 1; i <= 5; i++) {
    const item = cleanText(val(form, `item_${i}`), 100);
    const qty = trim(val(form, `qty_${i}`));
    const price = trim(val(form, `price_${i}`));
    if (!item && !qty && !price) continue;
    if (!item) throw bad('required', { field: `Item ${i}` });
    const q = whole(qty, `Quantity ${i}`);
    if (q === 0) throw bad('bad_number', { field: `Quantity ${i}` });
    lines.push([item, q, amount(price)]);
  }
  if (!lines.length) throw bad('lines_required');
  return lines;
}
const linesTotal = (lines: Line[]) => lines.reduce((sum, [, q, p]) => sum + q * p, 0);

function poCreate(db: Db, u: any, form: Form): Done {
  if (!INTERNAL.includes(u.role)) throw new Refuse(403, MSG.forbidden);
  const title = text(form, 'title', 'Title');
  const lines = readLines(form);
  const id = db.insert('purchase_orders', { user_id: u.id, title, total_cents: linesTotal(lines), status: 'Draft', created_at: STAMP });
  for (const [item, qty, price_cents] of lines) db.insert('po_lines', { po_id: id, item, qty, price_cents });
  audit(db, u, 'create', 'po', id, '', 'Draft');
  return [msg('po_saved', { id }), '/po'];
}

// A change to the lines: update the total and, after any approval, ask for approval again.
function poChanged(db: Db, u: any, r: any, action: string, total: number) {
  let status = r.status;
  const values: any = { total_cents: total };
  if ((status === 'Awaiting finance' || status === 'Approved') && !bugOn('P03')) {
    status = 'Submitted';
    Object.assign(values, { status, manager_approved_by: null, finance_approved_by: null });
  }
  db.update('purchase_orders', r.id, values);
  audit(db, u, action, 'po', r.id, `${r.status} total=${money(r.total_cents)}`, `${status} total=${money(total)}`);
  return status;
}

function poAct(db: Db, u: any, id: number, action: string, form: Form): Done {
  const r = record(db, 'purchase_orders', id);
  demand(poCheck(db, u, r, action));
  const before = r.status;
  let after = r.status;
  if (action === 'edit') {
    const lines = readLines(form);
    db.run('DELETE FROM po_lines WHERE po_id=?', id);
    for (const [item, qty, price_cents] of lines) db.insert('po_lines', { po_id: id, item, qty, price_cents });
    after = poChanged(db, u, r, 'edit', linesTotal(lines));
    return [msg('po_updated', { id, status: after }), `/po/${id}`];
  }
  if (action === 'submit') {
    after = 'Submitted';
    db.update('purchase_orders', id, { status: after });
  } else if (action === 'approve') {
    if (before === 'Submitted') {
      after = r.total_cents >= 100000 && !bugOn('P01') ? 'Awaiting finance' : 'Approved';
      db.update('purchase_orders', id, { status: after, manager_approved_by: u.id });
    } else {
      after = 'Approved';
      db.update('purchase_orders', id, { status: after, finance_approved_by: u.id });
    }
    notify(db, r.user_id, true, 'purchase order', id);
  } else if (action === 'reject') {
    after = 'Rejected';
    db.update('purchase_orders', id, { status: after });
    notify(db, r.user_id, false, 'purchase order', id);
  } else if (action === 'cancel') {
    after = 'Cancelled';
    db.update('purchase_orders', id, { status: after });
    db.run("UPDATE invoices SET status='Cancelled' WHERE po_id=?", id);
  } else if (action === 'receive') {
    const lines = poLines(db, id);
    const got = lines.map((line) => {
      const value = trim(val(form, `received_${line.id}`));
      return value ? whole(value, 'Quantity received now') : 0;
    });
    if (!got.some(Boolean)) throw bad('nothing_received');
    let complete = true;
    lines.forEach((line, i) => {
      const sum = line.received_qty + got[i];
      if (sum > line.qty && !bugOn('P04')) throw bad('over_received');
      db.update('po_lines', line.id, { received_qty: sum });
      complete = complete && sum >= line.qty;
    });
    after = complete ? 'Received' : 'Partially Received';
    db.update('purchase_orders', id, { status: after });
  } else if (action === 'invoice') {
    const cents = amount(val(form, 'amount'));
    const received = poLines(db, id).reduce((sum, l) => sum + l.received_qty * l.price_cents, 0);
    if (cents > (received || r.total_cents)) throw bad('invoice_too_high');
    db.insert('invoices', { po_id: id, amount_cents: cents, status: 'Recorded', created_at: STAMP });
  } else if (action === 'pay') {
    const inv = poInvoiceOf(db, id);
    db.update('invoices', inv.id, { status: 'Paid' });
    db.insert('payments', { kind: 'po', ref_id: id, amount_cents: inv.amount_cents, paid_by: u.id, created_at: STAMP });
    after = 'Paid';
    db.update('purchase_orders', id, { status: after });
  }
  audit(db, u, action, 'po', id, before, after);
  return [msg('po_' + action, { id, status: after }), action === 'receive' || action === 'invoice' ? `/po/${id}` : '/po'];
}

function poRemoveLine(db: Db, u: any, id: number, lineId: number): Done {
  const r = record(db, 'purchase_orders', id);
  demand(poCheck(db, u, r, 'edit'));
  const lines = poLines(db, id);
  if (!lines.some((l) => l.id === lineId)) throw new Refuse(403, MSG.not_found);
  if (lines.length < 2) throw bad('last_line');
  db.run('DELETE FROM po_lines WHERE id=?', lineId);
  const total = lines.filter((l) => l.id !== lineId).reduce((sum, l) => sum + l.qty * l.price_cents, 0);
  const status = poChanged(db, u, r, 'remove_line', bugOn('P07') ? r.total_cents : total);
  return [msg('po_updated', { id, status }), `/po/${id}`];
}

// ---------- expenses ----------
export function expenseCheck(db: Db, u: any, r: any, action: string): Problem {
  const status = r.status;
  if (action === 'pay') {
    if (u.role !== 'finance') return no('forbidden');
    if (status === 'Approved' || (status === 'Submitted' && bugOn('E02'))) return null;
    return status === 'Paid' ? no('already_paid', 422) : wrong(status);
  }
  if (u.role === 'auditor') {
    if (!bugOn('X01')) return no('read_only');
  } else if (u.role !== 'admin') {
    if (r.user_id === u.id) return no('own_request');
    if (requester(db, r).manager_id !== u.id) return no('forbidden');
  }
  return status === 'Submitted' ? null : wrong(status);
}

function expenseCreate(db: Db, u: any, form: Form): Done {
  if (!INTERNAL.includes(u.role)) throw new Refuse(403, MSG.forbidden);
  const category = choice(form, 'category', 'Category', Object.keys(LIMITS));
  const cents = amount(val(form, 'amount'));
  const day = date(form, 'date');
  const description = text(form, 'description', 'Description');
  const used = db.one('SELECT COALESCE(SUM(amount_cents),0) AS n FROM expense_claims WHERE user_id=? AND category=? ' +
    "AND substr(expense_date,1,7)=? AND status IN ('Submitted','Approved','Paid')", u.id, category, day.slice(0, 7)).n;
  if (used + cents > LIMITS[category] && !bugOn('E01')) throw bad('limit_exceeded');
  const id = db.insert('expense_claims', { user_id: u.id, category, amount_cents: cents, expense_date: day, description,
    status: 'Submitted', created_at: STAMP });
  audit(db, u, 'create', 'expense', id, '', 'Submitted');
  return [msg('expense_saved', { id }), '/expenses'];
}

function reimburse(db: Db, userId: number, cents: number) {
  const bal = balanceOf(db, userId);
  db.update('balances', bal.id, { reimbursed_cents: bal.reimbursed_cents + cents });
}

function expenseAct(db: Db, u: any, id: number, action: string): Done {
  const r = record(db, 'expense_claims', id);
  demand(expenseCheck(db, u, r, action));
  let after: string;
  if (action === 'approve') {
    after = 'Approved';
    const cents = bugOn('E04') ? Math.floor(r.amount_cents / 100) * 100 : r.amount_cents;
    db.update('expense_claims', id, { status: after, amount_cents: cents, decided_by: u.id });
    notify(db, r.user_id, true, 'expense claim', id);
  } else if (action === 'reject') {
    after = 'Rejected';
    db.update('expense_claims', id, { status: after, decided_by: u.id });
    if (bugOn('E03')) reimburse(db, r.user_id, r.amount_cents);
    notify(db, r.user_id, false, 'expense claim', id);
  } else {
    after = 'Paid';
    db.update('expense_claims', id, { status: after });
    db.insert('payments', { kind: 'expense', ref_id: id, amount_cents: r.amount_cents, paid_by: u.id, created_at: STAMP });
    if (!bugOn('E05')) reimburse(db, r.user_id, r.amount_cents);
  }
  audit(db, u, action, 'expense', id, r.status, after);
  return [msg('expense_' + action, { id }), '/expenses'];
}

// ---------- tickets ----------
export function ticketCheck(u: any, r: any, action: string): Problem {
  const status = r.status;
  if (action === 'assign') {
    if (u.role !== 'agent') return no('forbidden');
    return status === 'Open' && r.assignee_id === null ? null : wrong(status);
  }
  if (action === 'escalate' || action === 'resolve') {
    if (!(u.role === 'admin' || (u.role === 'agent' && r.assignee_id === u.id))) return no('forbidden');
    return status !== 'In Progress' || (action === 'escalate' && r.escalated) ? wrong(status) : null;
  }
  if (action === 'close') {
    if (u.role !== 'admin') return no('forbidden');
    return status === 'Resolved' ? null : wrong(status);
  }
  if (!(u.role === 'customer' && r.customer_id === u.id)) return no('forbidden');
  if (status !== 'Resolved') return wrong(status);
  const age = (Date.parse(NOW) - Date.parse(r.resolved_at)) / 86400000;
  return age <= 7 ? null : no('reopen_expired', 422);
}

function ticketCreate(db: Db, u: any, form: Form): Done {
  if (u.role !== 'customer') throw new Refuse(403, MSG.forbidden);
  const subject = text(form, 'subject', 'Subject');
  const description = text(form, 'description', 'Description');
  const priority = choice(form, 'priority', 'Priority', ['Low', 'Normal', 'High']);
  const id = db.insert('tickets', { customer_id: u.id, subject, description, priority, status: 'Open', created_at: STAMP });
  audit(db, u, 'create', 'ticket', id, '', 'Open');
  return [msg('ticket_saved', { id }), '/tickets'];
}

function ticketAct(db: Db, u: any, id: number, action: string, form: Form): Done {
  const r = record(db, 'tickets', id);
  demand(ticketCheck(u, r, action));
  let before = r.status;
  let after = r.status;
  if (action === 'assign') {
    after = 'In Progress';
    db.update('tickets', id, { status: after, assignee_id: u.id });
  } else if (action === 'escalate') {
    before = 'priority=' + r.priority;
    after = 'priority=' + (bugOn('T03') ? r.priority : 'High');
    db.update('tickets', id, { escalated: 1 });
    if (!bugOn('T03')) {
      const admin = db.one("SELECT id FROM users WHERE role='admin' ORDER BY id").id;
      db.update('tickets', id, { priority: 'High', assignee_id: admin });
    }
  } else if (action === 'resolve') {
    const note = cleanText(val(form, 'note'), 500);
    if (!note && !bugOn('T05')) throw bad('note_required');
    after = 'Resolved';
    db.update('tickets', id, { status: after, resolved_at: NOW });
    if (note) db.insert('ticket_notes', { ticket_id: id, user_id: u.id, kind: 'resolution', body: note, created_at: STAMP });
  } else if (action === 'reopen') {
    if (bugOn('T01')) return [msg('ticket_reopen', { id }), `/tickets/${id}`];
    after = 'Open';
    db.update('tickets', id, { status: after, assignee_id: null, resolved_at: null, escalated: 0 });
  } else if (action === 'close') {
    after = 'Closed';
    db.update('tickets', id, { status: after });
  }
  audit(db, u, action, 'ticket', id, before, after);
  return [msg('ticket_' + action, { id }), '/tickets'];
}

// ---------- employees ----------
export const approverOk = (p: any) => !!p && (p.role === 'manager' || p.role === 'admin') && (!!p.active || bugOn('B03'));

export function deactivateCheck(u: any, target: any): Problem {
  if (u.role !== 'hr' && u.role !== 'admin') return no('forbidden');
  if (!INTERNAL.includes(target.role) || target.role === 'admin' || target.id === u.id) return no('forbidden');
  return target.active ? null : wrong('Inactive');
}
const hrOnly = (u: any) => {
  if (u.role !== 'hr' && u.role !== 'admin') throw new Refuse(403, MSG.forbidden);
};

function employeeCreate(db: Db, u: any, form: Form): Done {
  hrOnly(u);
  const name = text(form, 'name', 'Name');
  const email = text(form, 'email', 'Email');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('bad_email');
  const managerId = val(form, 'manager_id');
  const manager = /^[0-9]{1,9}$/.test(managerId) ? db.get('users', Number(managerId)) : null;
  if (!approverOk(manager)) throw bad('bad_manager');
  const role = choice(form, 'role', 'Role', ['employee', 'manager']);
  if (!bugOn('B04') && db.one('SELECT 1 AS x FROM users WHERE lower(email)=lower(?)', email)) throw bad('duplicate_email');
  const id = db.insert('users', { name, email, password: spec('seed.json').password, role,
    manager_id: bugOn('B02') ? null : manager.id, active: 1 });
  db.insert('balances', { user_id: id, annual: bugOn('B01') ? 0 : 20, sick: bugOn('B01') ? 0 : 10 });
  audit(db, u, 'create', 'user', id, '', 'Active');
  return [msg('employee_created', { id }), '/employees'];
}

function employeeDeactivate(db: Db, u: any, id: number): Done {
  const target = record(db, 'users', id);
  demand(deactivateCheck(u, target));
  db.update('users', id, { active: 0 });
  if (!bugOn('B03')) db.run('DELETE FROM sessions WHERE user_id=?', id);
  audit(db, u, 'deactivate', 'user', id, 'Active', 'Inactive');
  return [msg('employee_deactivated', { id }), '/employees'];
}

function employeeBalance(db: Db, u: any, id: number, form: Form): Done {
  hrOnly(u);
  record(db, 'users', id);
  const bal = balanceOf(db, id);
  if (!bal) throw new Refuse(403, MSG.not_found);
  const column = choice(form, 'type', 'Type', ['Annual', 'Sick']).toLowerCase();
  const days = whole(val(form, 'days'), 'Days');
  if (days > 365) throw bad('bad_number', { field: 'Days' });
  db.update('balances', bal.id, { [column]: days });
  audit(db, u, 'adjust_balance', 'user', id, `${column}=${bal[column]}`, `${column}=${days}`);
  return [msg('balance_updated', { id }), `/employees/${id}`];
}

// ---------- dispatch ----------
const ID = '([0-9]{1,9})';
const ROUTES: [string, (db: Db, u: any, f: Form, m: string[]) => Done][] = [
  ['/employees', (db, u, f) => employeeCreate(db, u, f)],
  [`/employees/${ID}/deactivate`, (db, u, f, [i]) => employeeDeactivate(db, u, Number(i))],
  [`/employees/${ID}/balance`, (db, u, f, [i]) => employeeBalance(db, u, Number(i), f)],
  ['/leave', (db, u, f) => leaveCreate(db, u, f)],
  [`/leave/${ID}/(approve|reject|cancel)`, (db, u, f, [i, a]) => leaveAct(db, u, Number(i), a)],
  ['/po', (db, u, f) => poCreate(db, u, f)],
  [`/po/${ID}/(submit|approve|reject|cancel|edit|receive|invoice|pay)`, (db, u, f, [i, a]) => poAct(db, u, Number(i), a, f)],
  [`/po/${ID}/lines/${ID}/remove`, (db, u, f, [i, l]) => poRemoveLine(db, u, Number(i), Number(l))],
  ['/expenses', (db, u, f) => expenseCreate(db, u, f)],
  [`/expenses/${ID}/(approve|reject|pay)`, (db, u, f, [i, a]) => expenseAct(db, u, Number(i), a)],
  ['/tickets', (db, u, f) => ticketCreate(db, u, f)],
  [`/tickets/${ID}/(assign|escalate|resolve|reopen|close)`, (db, u, f, [i, a]) => ticketAct(db, u, Number(i), a, f)],
];

// status 303 = done; 403/422 = refused; 404 = no such action.
export function perform(db: Db, u: any, path: string, form: Form): { status: number; message: string; target: string | null } {
  for (const [pattern, handler] of ROUTES) {
    const m = new RegExp(`^${pattern}$`).exec(path);
    if (!m) continue;
    if (!u) return { status: 403, message: MSG.login_required, target: '/login' };
    const x01 = bugOn('X01') && /^\/(leave|po|expenses)\/[0-9]+\/(approve|reject)$/.test(path);
    if (u.role === 'auditor' && !x01) return { status: 403, message: MSG.read_only, target: null };
    db.c.exec('BEGIN IMMEDIATE');
    try {
      db.run("DELETE FROM meta WHERE key='stale_leave'");
      const [message, target] = handler(db, u, form, m.slice(1));
      db.c.exec('COMMIT');
      return { status: 303, message, target };
    } catch (e) {
      db.c.exec('ROLLBACK');
      if (e instanceof Refuse) return { status: e.status, message: e.message, target: null };
      throw e;
    }
  }
  return { status: 404, message: MSG.not_found, target: null };
}
