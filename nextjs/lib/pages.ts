// Builds a small page description (stats, tables, details, forms) that components/View.tsx renders.
import { bugOn } from './bugs';
import { Db, NOW } from './db';
import { INTERNAL, approverOk, balanceOf, deactivateCheck, expenseCheck, isOrphan, leaveCheck, money, poCheck,
  poInvoiceOf, poLines, requester, seesLeave, seesMoney, seesTicket, ticketCheck } from './logic';
import type { Block, Field, Model, Row } from './model';

const NAV: [string, string, string[] | null][] = [['/', 'Dashboard', null], ['/employees', 'Employees', ['admin', 'hr', 'auditor']],
  ['/leave', 'Leave', [...INTERNAL, 'auditor']], ['/po', 'Purchase orders', [...INTERNAL, 'auditor']],
  ['/expenses', 'Expenses', [...INTERNAL, 'auditor']], ['/tickets', 'Tickets', ['admin', 'agent', 'customer', 'auditor']],
  ['/balances', 'Balances', [...INTERNAL, 'auditor']], ['/notifications', 'Notifications', null],
  ['/audit', 'Audit log', ['admin', 'hr', 'auditor']]];

export const nav = (u: any) => NAV.filter(([, , roles]) => !roles || roles.includes(u.role)).map(([href, label]) => ({ href, label }));

const action = (label: string, url: string) => ({ label, url });
const row = (id: number, href: string | null, cells: any[], actions: { label: string; url: string }[] = []): Row =>
  ({ id, href, cells: cells.map(String), actions });
const table = (caption: string, columns: string[], rows: Row[]): Block => ({ t: 'table', caption, columns, rows });
const details = (items: [string, any][]): Block => ({ t: 'details', items: items.map(([k, v]) => [k, String(v)]) });
const field = (name: string, label: string, type = 'text', value: any = '', options: [any, string][] = []): Field =>
  ({ name, label, type, value: String(value), options: options.map(([v, l]) => [String(v), l]) });
const form = (heading: string, url: string, submit: string, fields: Field[]): Block => ({ t: 'form', heading, url, submit, fields });
const options = (...values: string[]): [string, string][] => values.map((v) => [v, v]);
const link = (href: string, label: string): Block => ({ t: 'links', links: [[href, label]] });
const actionsBlock = (actions: { label: string; url: string }[]): Block => ({ t: 'actions', actions });
const nameOf = (db: Db, id: number | null) => (id ? db.get('users', id).name : '—');
const actionsFor = (verbs: [string, string][], base: string, check: (verb: string) => unknown) =>
  verbs.filter(([verb]) => !check(verb)).map(([verb, label]) => action(label, `${base}/${verb}`));

// ---------- per-flow rows ----------
const leaveTitle = (r: any) => `${r.type} leave ${r.start_date} to ${r.end_date}`;
const leaveActions = (db: Db, u: any, r: any) =>
  actionsFor([['approve', 'Approve'], ['reject', 'Reject'], ['cancel', 'Cancel']], `/leave/${r.id}`, (a) => leaveCheck(db, u, r, a));
const leaveRow = (db: Db, u: any, r: any, status?: string) =>
  row(r.id, `/leave/${r.id}`, [leaveTitle(r), nameOf(db, r.user_id), r.days, status ?? r.status], leaveActions(db, u, r));

const poActions = (db: Db, u: any, r: any) =>
  actionsFor([['submit', 'Submit'], ['approve', 'Approve'], ['reject', 'Reject'], ['cancel', 'Cancel'], ['pay', 'Pay']],
    `/po/${r.id}`, (a) => poCheck(db, u, r, a));
const poRow = (db: Db, u: any, r: any) =>
  row(r.id, `/po/${r.id}`, [r.title, nameOf(db, r.user_id), money(r.total_cents), r.status], poActions(db, u, r));

const expenseTitle = (r: any) => `${r.category}: ${r.description}`;
const expenseActions = (db: Db, u: any, r: any) =>
  actionsFor([['approve', 'Approve'], ['reject', 'Reject'], ['pay', 'Pay']], `/expenses/${r.id}`, (a) => expenseCheck(db, u, r, a));
const expenseRow = (db: Db, u: any, r: any) =>
  row(r.id, `/expenses/${r.id}`, [expenseTitle(r), nameOf(db, r.user_id), money(r.amount_cents), r.expense_date, r.status],
    expenseActions(db, u, r));

const ticketActions = (u: any, r: any) =>
  actionsFor([['assign', 'Assign to me'], ['escalate', 'Escalate'], ['reopen', 'Reopen'], ['close', 'Close']],
    `/tickets/${r.id}`, (a) => ticketCheck(u, r, a));
const ticketRow = (db: Db, u: any, r: any) =>
  row(r.id, `/tickets/${r.id}`, [r.subject, nameOf(db, r.customer_id), r.priority, nameOf(db, r.assignee_id),
    r.escalated ? 'Escalated' : '', r.status], ticketActions(u, r));

const LEAVE_COLS = ['ID', 'Title', 'Requester', 'Days', 'Status', 'Actions'];
const PO_COLS = ['ID', 'Title', 'Requester', 'Total', 'Status', 'Actions'];
const EXPENSE_COLS = ['ID', 'Title', 'Requester', 'Amount', 'Date', 'Status', 'Actions'];
const TICKET_COLS = ['ID', 'Title', 'Customer', 'Priority', 'Assignee', 'Label', 'Status', 'Actions'];

// My records first, then everyone else's that this user may see.
function splitList(db: Db, u: any, noun: string, columns: string[], records: any[], sees: (db: Db, u: any, r: any) => boolean,
  make: (r: any) => Row, hidden: (r: any) => boolean = () => false): Block[] {
  const blocks: Block[] = [];
  if (INTERNAL.includes(u.role)) {
    blocks.push(table(`My ${noun}`, columns, records.filter((r) => r.user_id === u.id && !hidden(r)).map(make)));
  }
  const others = records.filter((r) => r.user_id !== u.id && sees(db, u, r) && !(u.role !== 'auditor' && isOrphan(requester(db, r))));
  if (['manager', 'hr', 'admin', 'auditor', 'finance'].includes(u.role) && (u.role !== 'finance' || noun !== 'leave requests')) {
    const caption = u.role === 'manager' ? `Team ${noun}` : u.role === 'auditor' ? `All ${noun}` : `Other people's ${noun}`;
    blocks.push(table(caption, columns, others.map(make)));
  }
  return blocks;
}

// ---------- dashboard ----------
// What this user may really decide now (clean rules, whatever bugs are on).
function pendingRows(db: Db, u: any): Row[] {
  const { role, id: me } = u;
  const rows: Row[] = [];
  const add = (r: any, kind: string, path: string, title: string) =>
    rows.push(row(r.id, `/${path}/${r.id}`, [title, kind, nameOf(db, r.user_id), r.status]));
  for (const r of db.all("SELECT * FROM leave_requests WHERE status='Requested' ORDER BY id")) {
    const p = requester(db, r);
    if (!isOrphan(p) && (role === 'admin' || (r.user_id !== me && (role === 'hr' || (role === 'manager' && p.manager_id === me))))) {
      add(r, 'Leave', 'leave', leaveTitle(r));
    }
  }
  for (const r of db.all("SELECT * FROM purchase_orders WHERE status IN ('Submitted','Awaiting finance') ORDER BY id")) {
    const p = requester(db, r);
    const mine = r.status === 'Submitted' ? p.manager_id === me : role === 'finance';
    if (!isOrphan(p) && (role === 'admin' || (r.user_id !== me && mine))) add(r, 'Purchase order', 'po', r.title);
  }
  for (const r of db.all("SELECT * FROM expense_claims WHERE status='Submitted' ORDER BY id")) {
    const p = requester(db, r);
    if (!isOrphan(p) && (role === 'admin' || (r.user_id !== me && p.manager_id === me))) add(r, 'Expense claim', 'expenses', expenseTitle(r));
  }
  return rows;
}

function dashboard(db: Db, u: any): Model {
  const blocks: Block[] = [{ t: 'text', text: `Signed in as ${u.name} (${u.role}). Today is ${NOW}.` }];
  if (['admin', 'hr', 'manager', 'finance'].includes(u.role)) {
    const rows = pendingRows(db, u);
    blocks.push({ t: 'stat', label: 'Pending my approval', value: String(rows.length + (bugOn('X03') ? 1 : 0)) });
    blocks.push(table('Pending my approval', ['ID', 'Title', 'Type', 'Requester', 'Status'], rows));
  }
  if (u.role === 'agent') {
    const skip = bugOn('T02') ? ['Closed'] : ['Closed', 'Resolved'];
    const mine = db.all('SELECT * FROM tickets WHERE assignee_id=? ORDER BY id', u.id).filter((r) => !skip.includes(r.status));
    const queue = db.all("SELECT * FROM tickets WHERE status='Open' AND assignee_id IS NULL ORDER BY id");
    blocks.push({ t: 'stat', label: 'My open tickets', value: String(mine.length) });
    blocks.push(table('My open tickets', TICKET_COLS, mine.map((r) => ticketRow(db, u, r))));
    blocks.push(table('Unassigned queue', TICKET_COLS, queue.map((r) => ticketRow(db, u, r))));
  }
  if (u.role === 'customer') {
    const own = db.all('SELECT * FROM tickets WHERE customer_id=? ORDER BY id', u.id);
    blocks.push(table('My tickets', TICKET_COLS, own.map((r) => ticketRow(db, u, r))));
  }
  return { title: 'Dashboard', blocks };
}

// ---------- pages ----------
// Returns the page description, or null when it does not exist for this user.
export function page(db: Db, u: any, path: string): Model | null {
  const role = u.role;
  if (path === '/') return dashboard(db, u);
  const parts = path.replace(/^\/|\/$/g, '').split('/');
  const section = '/' + parts[0];
  const current = nav(u).find((n) => n.href === section);
  if (!current || parts.length > 2) return null;
  const sub = parts[1];
  if (sub === 'new') return newPage(db, u, section);
  if (sub !== undefined) {
    const detail = DETAIL[section];
    return detail && /^[0-9]{1,9}$/.test(sub) ? detail(db, u, Number(sub)) : null;
  }
  const internal = INTERNAL.includes(role);
  const blocks: Block[] = [];
  if (section === '/employees') {
    if (role === 'hr' || role === 'admin') blocks.push(link('/employees/new', 'New employee'));
    const people = db.all('SELECT * FROM users ORDER BY id').filter((p) => INTERNAL.includes(p.role));
    blocks.push(table('Employees', ['ID', 'Title', 'Email', 'Role', 'Manager', 'Status', 'Actions'], people.map((p) =>
      row(p.id, `/employees/${p.id}`, [p.name, p.email, p.role, nameOf(db, p.manager_id), p.active ? 'Active' : 'Inactive'],
        deactivateCheck(u, p) ? [] : [action('Deactivate', `/employees/${p.id}/deactivate`)]))));
    blocks.push(table('Approvers and assignees', ['ID', 'Title', 'Role', 'Status'],
      people.filter((p) => p.role !== 'employee' && (p.active || bugOn('B03')))
        .map((p) => row(p.id, null, [p.name, p.role, p.active ? 'Active' : 'Inactive']))));
  } else if (section === '/leave') {
    if (internal) blocks.push(link('/leave/new', 'New leave request'));
    const records = db.all('SELECT * FROM leave_requests ORDER BY id');
    const stale = db.one("SELECT value FROM meta WHERE key='stale_leave'");
    const outdated = (r: any) => !!stale && Number(stale.value) === r.id && r.user_id === u.id;
    const make = (r: any) => leaveRow(db, u, r, outdated(r) ? 'Requested' : undefined);
    // A row still shown with its old status (L12) is not also hidden (L05).
    const hidden = (r: any) => bugOn('L05') && r.status === 'Approved' && !outdated(r);
    blocks.push(...splitList(db, u, 'leave requests', LEAVE_COLS, records, seesLeave, make, hidden));
  } else if (section === '/po') {
    if (internal) blocks.push(link('/po/new', 'New purchase order'));
    const records = db.all('SELECT * FROM purchase_orders ORDER BY id');
    blocks.push(...splitList(db, u, 'purchase orders', PO_COLS, records, seesMoney, (r) => poRow(db, u, r)));
  } else if (section === '/expenses') {
    if (internal) blocks.push(link('/expenses/new', 'New expense claim'));
    const records = db.all('SELECT * FROM expense_claims ORDER BY id');
    blocks.push(...splitList(db, u, 'expense claims', EXPENSE_COLS, records, seesMoney, (r) => expenseRow(db, u, r)));
  } else if (section === '/tickets') {
    if (role === 'customer') blocks.push(link('/tickets/new', 'New ticket'));
    let records = db.all('SELECT * FROM tickets ORDER BY id');
    if (role === 'customer') records = records.filter((r) => r.customer_id === u.id);
    blocks.push(table(role === 'customer' ? 'My tickets' : 'All tickets', TICKET_COLS, records.map((r) => ticketRow(db, u, r))));
  } else if (section === '/balances') {
    let people = db.all('SELECT * FROM users ORDER BY id').filter((p) => INTERNAL.includes(p.role));
    if (!['hr', 'admin', 'auditor'].includes(role)) {
      people = people.filter((p) => p.id === u.id || (role === 'manager' && p.manager_id === u.id));
    }
    blocks.push(table('Balances', ['ID', 'Title', 'Annual', 'Sick', 'Unpaid', 'Reimbursed total', 'Status'], people.map((p) => {
      const b = balanceOf(db, p.id);
      return row(p.id, null, [p.name, b.annual, b.sick, 'Unlimited', money(b.reimbursed_cents), p.active ? 'Active' : 'Inactive']);
    })));
  } else if (section === '/notifications') {
    const notes = db.all('SELECT * FROM notifications WHERE user_id=? ORDER BY id', u.id);
    blocks.push(table('My notifications', ['ID', 'Title', 'Date', 'Status'],
      notes.map((n) => row(n.id, null, [n.message, n.created_at.slice(0, 10), 'Sent']))));
  } else {
    const entries = db.all('SELECT * FROM audit_log ORDER BY id');
    blocks.push(table('Audit log', ['ID', 'Title', 'Who', 'Before', 'After', 'Note'], entries.map((a) =>
      row(a.id, null, [`${a.action} ${a.entity} #${a.record_id}`, nameOf(db, a.actor_id), a.before_value, a.after_value, a.note]))));
  }
  return { title: current.label, blocks };
}

function newPage(db: Db, u: any, section: string): Model | null {
  const internal = INTERNAL.includes(u.role);
  if (section === '/employees' && (u.role === 'hr' || u.role === 'admin')) {
    const managers: [any, string][] = [['', 'Choose a manager'],
      ...db.all('SELECT * FROM users ORDER BY id').filter(approverOk).map((p): [number, string] => [p.id, p.name])];
    return { title: 'New employee', blocks: [form('Employee details', '/employees', 'Create employee', [
      field('name', 'Name'), field('email', 'Email', 'email'), field('manager_id', 'Manager', 'select', '', managers),
      field('role', 'Role', 'select', '', options('employee', 'manager'))])] };
  }
  if (section === '/leave' && internal) {
    return { title: 'New leave request', blocks: [form('Request', '/leave', 'Submit leave request', [
      field('type', 'Type', 'select', '', options('Annual', 'Sick', 'Unpaid')), field('start_date', 'Start date', 'date'),
      field('end_date', 'End date', 'date'), field('reason', 'Reason')])] };
  }
  if (section === '/po' && internal) {
    return { title: 'New purchase order', blocks: [form('Order', '/po', 'Save purchase order', [field('title', 'Title'), ...lineFields([])])] };
  }
  if (section === '/expenses' && internal) {
    return { title: 'New expense claim', blocks: [form('Claim', '/expenses', 'Submit claim', [
      field('category', 'Category', 'select', '', options('Travel', 'Meals', 'Other')),
      field('amount', 'Amount'), field('date', 'Date', 'date'), field('description', 'Description')])] };
  }
  if (section === '/tickets' && u.role === 'customer') {
    return { title: 'New ticket', blocks: [form('Ticket', '/tickets', 'Create ticket', [
      field('subject', 'Subject'), field('description', 'Description', 'textarea'),
      field('priority', 'Priority', 'select', '', options('Low', 'Normal', 'High'))])] };
  }
  return null;
}

function lineFields(lines: any[]): Field[] {
  return [1, 2, 3, 4, 5].flatMap((i) => {
    const l = lines[i - 1];
    return [field(`item_${i}`, `Item ${i}`, 'text', l?.item ?? ''), field(`qty_${i}`, `Quantity ${i}`, 'text', l?.qty ?? ''),
      field(`price_${i}`, `Unit price ${i}`, 'text', l ? money(l.price_cents) : '')];
  });
}

function employeePage(db: Db, u: any, id: number): Model | null {
  const p = db.get('users', id);
  if (!p || !INTERNAL.includes(p.role)) return null;
  const b = balanceOf(db, id);
  const blocks: Block[] = [details([['Email', p.email], ['Role', p.role], ['Manager', nameOf(db, p.manager_id)],
    ['Status', p.active ? 'Active' : 'Inactive'], ['Annual balance', b.annual], ['Sick balance', b.sick]])];
  if (!deactivateCheck(u, p)) blocks.push(actionsBlock([action('Deactivate', `/employees/${id}/deactivate`)]));
  if (u.role === 'hr' || u.role === 'admin') {
    blocks.push(form('Adjust balance', `/employees/${id}/balance`, 'Update balance', [
      field('type', 'Type', 'select', '', options('Annual', 'Sick')), field('days', 'Days')]));
  }
  return { title: p.name, blocks };
}

function leavePage(db: Db, u: any, id: number): Model | null {
  const r = db.get('leave_requests', id);
  if (!r || !seesLeave(db, u, r)) return null;
  return { title: `Leave request #${id}: ${leaveTitle(r)}`, blocks: [
    details([['Requester', nameOf(db, r.user_id)], ['Type', r.type], ['Start date', r.start_date], ['End date', r.end_date],
      ['Days', r.days], ['Reason', r.reason], ['Status', r.status]]),
    actionsBlock(leaveActions(db, u, r))] };
}

function poPage(db: Db, u: any, id: number): Model | null {
  const r = db.get('purchase_orders', id);
  if (!r || !seesMoney(db, u, r)) return null;
  const lines = poLines(db, id);
  const removable = lines.length > 1 && !poCheck(db, u, r, 'edit');
  const blocks: Block[] = [
    details([['Requester', nameOf(db, r.user_id)], ['Total', money(r.total_cents)], ['Status', r.status],
      ['Manager approval', nameOf(db, r.manager_approved_by)], ['Finance approval', nameOf(db, r.finance_approved_by)]]),
    actionsBlock(poActions(db, u, r)),
    table('Lines', ['ID', 'Title', 'Quantity', 'Unit price', 'Line total', 'Received', 'Status', 'Actions'], lines.map((l) =>
      row(l.id, null, [l.item, l.qty, money(l.price_cents), money(l.qty * l.price_cents), l.received_qty,
        l.received_qty >= l.qty ? 'Complete' : 'Open'], removable ? [action('Remove line', `/po/${id}/lines/${l.id}/remove`)] : [])))];
  const inv = poInvoiceOf(db, id);
  if (inv) {
    const pays = db.all("SELECT * FROM payments WHERE kind='po' AND ref_id=? ORDER BY id", id);
    blocks.push(details([['Invoice amount', money(inv.amount_cents)], ['Invoice status', inv.status],
      ['Payments', pays.length], ['Total paid', money(pays.reduce((s, p) => s + p.amount_cents, 0))]]));
  }
  if (!poCheck(db, u, r, 'edit')) blocks.push(form('Edit lines', `/po/${id}/edit`, 'Save changes', lineFields(lines)));
  if (!poCheck(db, u, r, 'receive')) {
    blocks.push(form('Goods receipt', `/po/${id}/receive`, 'Record receipt',
      lines.map((l) => field(`received_${l.id}`, `Quantity received now: ${l.item} (line ${l.id})`))));
  }
  if (!poCheck(db, u, r, 'invoice')) {
    blocks.push(form('Invoice', `/po/${id}/invoice`, 'Record invoice', [field('amount', 'Invoice amount')]));
  }
  return { title: `Purchase order #${id}: ${r.title}`, blocks };
}

function expensePage(db: Db, u: any, id: number): Model | null {
  const r = db.get('expense_claims', id);
  if (!r || !seesMoney(db, u, r)) return null;
  return { title: `Expense claim #${id}: ${expenseTitle(r)}`, blocks: [
    details([['Requester', nameOf(db, r.user_id)], ['Category', r.category], ['Amount', money(r.amount_cents)],
      ['Date', r.expense_date], ['Description', r.description], ['Status', r.status]]),
    actionsBlock(expenseActions(db, u, r))] };
}

function ticketPage(db: Db, u: any, id: number): Model | null {
  const r = db.get('tickets', id);
  if (!r || !seesTicket(u, r)) return null;
  const notes = db.all('SELECT * FROM ticket_notes WHERE ticket_id=? ORDER BY id', id);
  const blocks: Block[] = [
    details([['Customer', nameOf(db, r.customer_id)], ['Priority', r.priority], ['Assignee', nameOf(db, r.assignee_id)],
      ['Label', r.escalated ? 'Escalated' : '—'], ['Status', r.status], ['Resolved on', r.resolved_at || '—'],
      ['Description', r.description]]),
    actionsBlock(ticketActions(u, r))];
  if (!ticketCheck(u, r, 'resolve')) {
    blocks.push(form('Resolve ticket', `/tickets/${id}/resolve`, 'Resolve', [field('note', 'Resolution note', 'textarea')]));
  }
  blocks.push(table('History', ['ID', 'Title', 'By', 'Date', 'Status'],
    notes.map((n) => row(n.id, null, [n.body, nameOf(db, n.user_id), n.created_at.slice(0, 10), n.kind]))));
  return { title: `Ticket #${id}: ${r.subject}`, blocks };
}

const DETAIL: Record<string, (db: Db, u: any, id: number) => Model | null> =
  { '/employees': employeePage, '/leave': leavePage, '/po': poPage, '/expenses': expensePage, '/tickets': ticketPage };
