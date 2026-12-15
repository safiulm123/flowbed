// One scripted trigger per bug. run() returns true when the bug's symptom is visible.
// `may` lists the truth-dump paths that are allowed to differ from the same run in clean mode.
const leave = (d, type, start, end, who = 'eli') => d.submit(who, '/leave/new', 'Submit leave request',
  { Type: type, 'Start date': start, 'End date': end, Reason: 'Trip' });
const newEmployee = (d, email = 'nina@flowbed.test') => d.submit('hana', '/employees/new', 'Create employee',
  { Name: 'Nina New', Email: email, Manager: 'Max', Role: 'employee' });
const claim = (d, category, amount) => d.submit('eli', '/expenses/new', 'Submit claim',
  { Category: category, Amount: amount, Date: '2026-01-12', Description: 'Client dinner' });
const balance = async (d, id, column) => (await d.rows('ada', '/balances'))[id]?.[column];
const status = async (d, who, path, id, caption) => (await d.rows(who, path, caption))[id]?.Status;

const MINE = 'My leave requests';
const EFFECTS = ['audit_log', 'notifications'];

export const SCENARIOS = {
  B01: { may: ['balances.10'], run: async (d) => {
    await newEmployee(d);
    return (await balance(d, 13, 'Annual')) === '0' && (await balance(d, 13, 'Sick')) === '0';
  } },
  B02: { may: ['users.13.manager_id'], run: async (d) => {
    await newEmployee(d);
    await leave(d, 'Annual', '2026-02-09', '2026-02-10', 'nina');
    return !(await d.rows('max', '/leave'))[9];
  } },
  B03: { may: [], run: async (d) => {
    await d.act('hana', '/employees', 4, 'Deactivate', 'Employees');
    const listed = (await d.options('hana', '/employees/new', 'Manager')).includes('Mia');
    return (await d.login('mia')) && listed;
  } },
  B04: { may: ['users.13', 'balances.10', 'audit_log'], run: async (d) => (await newEmployee(d, 'eli@flowbed.test')).ok },
  L01: { may: ['balances.5.annual', 'leave_requests.1.deducted_days'], run: async (d) => {
    const before = await balance(d, 5, 'Annual');
    await d.act('max', '/leave', 1, 'Approve');
    return (await balance(d, 5, 'Annual')) === before;
  } },
  L02: { may: ['balances.5.annual'], run: async (d) => {
    const before = await balance(d, 5, 'Annual');
    await d.act('max', '/leave', 1, 'Reject');
    return (await balance(d, 5, 'Annual')) !== before;
  } },
  L03: { may: ['leave_requests.6', 'balances.3.annual', ...EFFECTS], run: async (d) =>
    (await d.act('max', '/leave', 6, 'Approve')).ok },
  L04: { may: ['balances.5.annual', 'leave_requests.1.deducted_days', ...EFFECTS], run: async (d) => {
    await d.act('max', '/leave', 1, 'Approve');
    return (await d.act('max', '/leave', 1, 'Approve')).ok && (await balance(d, 5, 'Annual')) === '14';
  } },
  L05: { may: [], run: async (d) => {
    await d.act('max', '/leave', 1, 'Approve');
    return !(await d.rows('eli', '/leave', MINE))[1] && !!(await d.rows('max', '/leave'))[1];
  } },
  L06: { may: ['balances.5.sick', 'leave_requests.4.deducted_days'], run: async (d) => {
    await d.act('eli', '/leave', 4, 'Cancel');
    return (await balance(d, 5, 'Sick')) === '8';
  } },
  L07: { may: ['leave_requests.9', 'audit_log'], run: async (d) => (await leave(d, 'Annual', '2026-02-20', '2026-02-18')).ok },
  L08: { may: ['leave_requests.9', 'balances.5.sick', ...EFFECTS], run: async (d) => {
    const saved = await leave(d, 'Sick', '2026-05-04', '2026-05-29');
    const approved = await d.act('max', '/leave', 9, 'Approve');
    return saved.ok && approved.ok && Number(await balance(d, 5, 'Sick')) < 0;
  } },
  L09: { may: ['leave_requests.9', 'audit_log'], run: async (d) => (await leave(d, 'Annual', '2026-02-03', '2026-02-05')).ok },
  L10: { may: ['leave_requests.1', 'balances.5.annual', ...EFFECTS], run: async (d) =>
    (await d.act('mia', '/leave', 1, 'Approve')).ok },
  L11: { may: ['leave_requests.9.days'], run: async (d) => {
    await leave(d, 'Annual', '2026-02-13', '2026-02-16');
    return (await d.rows('eli', '/leave', MINE))[9]?.Days === '4';
  } },
  L12: { may: [], run: async (d) => {
    await d.act('max', '/leave', 1, 'Approve');
    return (await status(d, 'eli', '/leave', 1, MINE)) === 'Requested' && (await status(d, 'max', '/leave', 1)) === 'Approved';
  } },
  L13: { may: ['leave_requests.9', 'audit_log'], run: async (d) => {
    const saved = await leave(d, 'Sick', '2026-02-09', '2026-02-10');
    return saved.ok && !(await d.rows('eli', '/leave', MINE))[9];
  } },
  P01: { may: ['purchase_orders.2.status', 'audit_log'], run: async (d) => {
    await d.act('max', '/po', 2, 'Approve');
    return (await status(d, 'max', '/po', 2)) === 'Approved';
  } },
  P02: { may: ['purchase_orders.1', ...EFFECTS], run: async (d) => (await d.act('eli', '/po', 1, 'Approve')).ok },
  P03: { may: ['purchase_orders.5.status', 'purchase_orders.5.manager_approved_by', 'audit_log'], run: async (d) => {
    await d.submit('eva', '/po/5', 'Save changes', { 'Unit price 1': '300' });
    const po = await d.details('eva', '/po/5');
    return po.Status === 'Approved' && po.Total === '900.00';
  } },
  P04: { may: ['po_lines.5.received_qty', 'purchase_orders.5.status', 'audit_log'], run: async (d) =>
    (await d.submit('eva', '/po/5', 'Record receipt', { 'Quantity received now: Monitors (line 5)': '5' })).ok },
  P05: { may: ['invoices.3', 'payments.3', 'purchase_orders.5.status', 'audit_log'], run: async (d) => {
    const recorded = await d.submit('fay', '/po/5', 'Record invoice', { 'Invoice amount': '600' });
    const paid = await d.detailAct('fay', '/po/5', 'Pay');
    return recorded.ok && paid.ok;
  } },
  P06: { may: ['payments.4', 'audit_log'], run: async (d) => {
    await d.act('fay', '/po', 8, 'Pay');
    await d.act('fay', '/po', 8, 'Pay');
    return (await d.details('fay', '/po/8')).Payments === '2';
  } },
  P07: { may: ['purchase_orders.10.total_cents', 'audit_log'], run: async (d) => {
    await d.submit('eli', '/po/new', 'Save purchase order', { Title: 'Supplies',
      'Item 1': 'Paper', 'Quantity 1': '10', 'Unit price 1': '5', 'Item 2': 'Toner', 'Quantity 2': '2', 'Unit price 2': '40' });
    await d.act('eli', '/po/10', 11, 'Remove line', 'Lines');
    return (await d.details('eli', '/po/10')).Total === '130.00';
  } },
  P08: { may: ['purchase_orders.9.status', 'invoices.2.status', 'audit_log'], run: async (d) =>
    (await d.act('ed', '/po', 9, 'Cancel')).ok },
  E01: { may: ['expense_claims.9', 'audit_log'], run: async (d) => (await claim(d, 'Meals', '140.00')).ok },
  E02: { may: ['expense_claims.1.status', 'payments.3', 'balances.5.reimbursed_cents', 'audit_log'], run: async (d) =>
    (await d.act('fay', '/expenses', 1, 'Pay')).ok },
  E03: { may: ['balances.5.reimbursed_cents'], run: async (d) => {
    await d.act('max', '/expenses', 1, 'Reject');
    return (await balance(d, 5, 'Reimbursed total')) === '145.50';
  } },
  E04: { may: ['expense_claims.1.amount_cents'], run: async (d) => {
    await d.act('max', '/expenses', 1, 'Approve');
    return (await d.details('eli', '/expenses/1')).Amount === '120.00';
  } },
  E05: { may: ['balances.5.reimbursed_cents'], run: async (d) => {
    await d.act('fay', '/expenses', 4, 'Pay');
    return (await balance(d, 5, 'Reimbursed total')) === '25.00';
  } },
  T01: { may: ['tickets.4', 'audit_log'], run: async (d) => {
    const r = await d.act('cal', '/tickets', 4, 'Reopen');
    return r.ok && (await status(d, 'cal', '/tickets', 4)) === 'Resolved';
  } },
  T02: { may: [], run: async (d) => {
    const before = await d.stat('alan', '/', 'My open tickets');
    await d.submit('alan', '/tickets/3', 'Resolve', { 'Resolution note': 'Refund issued' });
    return (await d.stat('alan', '/', 'My open tickets')) === before;
  } },
  T03: { may: ['tickets.3.priority', 'tickets.3.assignee_id', 'audit_log'], run: async (d) => {
    await d.act('alan', '/tickets', 3, 'Escalate');
    const t = (await d.rows('ada', '/tickets'))[3];
    return t.Label === 'Escalated' && t.Priority === 'Normal' && t.Assignee === 'Alan';
  } },
  T04: { may: [], run: async (d) => {
    const r = await d.get('cora', '/tickets/2');
    return r.status === 200 && r.body.includes('Cannot log in to portal');
  } },
  T05: { may: ['tickets.3.status', 'tickets.3.resolved_at', 'audit_log'], run: async (d) =>
    (await d.submit('alan', '/tickets/3', 'Resolve', {})).ok },
  X01: { may: ['leave_requests.1', 'balances.5.annual', ...EFFECTS], run: async (d) =>
    (await d.act('aud', '/leave', 1, 'Approve')).ok },
  X02: { may: ['audit_log'], run: async (d) => {
    const r = await d.act('ada', '/leave', 1, 'Approve');
    return r.ok && !Object.values(await d.rows('ada', '/audit')).some((a) => a.Note === 'override');
  } },
  X03: { may: [], run: async (d) => {
    const count = await d.stat('max', '/', 'Pending my approval');
    return count !== (await d.count('max', '/', 'Pending my approval'));
  } },
  X04: { may: ['notifications'], run: async (d) => {
    await d.act('max', '/leave', 1, 'Reject');
    return Object.keys(await d.rows('eli', '/notifications')).length === 0;
  } },
};

// Paths (table.id or table.id.field) that differ between two truth dumps.
export function diff(a, b) {
  const x = JSON.parse(a), y = JSON.parse(b), out = [];
  for (const table of Object.keys(x)) {
    const left = new Map(x[table].map((r) => [r.id, r])), right = new Map(y[table].map((r) => [r.id, r]));
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const l = left.get(id), r = right.get(id);
      if (!l || !r) out.push(`${table}.${id}`);
      else for (const k of Object.keys(l)) if (l[k] !== r[k]) out.push(`${table}.${id}.${k}`);
    }
  }
  return out;
}
export const allowed = (path, may) => may.some((m) => path === m || path.startsWith(m + '.'));
