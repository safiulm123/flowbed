// Clean-mode checks: every rule in spec/rules.md, mostly through refused direct POSTs.
export async function cleanRules(d, server) {
  const failures = [];
  const check = (name, ok) => { if (!ok) failures.push(name); };
  const truth = async () => JSON.parse(await server.truth());
  const row = async (table, id) => (await truth())[table].find((r) => r.id === id) ?? {};
  const fresh = async () => { await d.close(); await server.reset(); };

  // A refused POST answers the given status and changes nothing.
  async function refused(name, who, path, form, code) {
    await d.session(who);
    const before = await server.truth();
    const got = await d.post(who, path, form);
    check(`${name}: expected ${code}, got ${got}`, got === code);
    check(`${name}: state changed`, (await server.truth()) === before);
  }
  async function done(name, who, path, form) {
    const got = await d.post(who, path, form);
    check(`${name}: expected 303, got ${got}`, got === 303);
  }
  const L = (type, start_date, end_date) => ({ type, start_date, end_date, reason: 'Trip' });
  const E = (name, email, manager_id = '3') => ({ name, email, manager_id, role: 'employee' });

  await fresh();
  await refused('duplicate email', 'hana', '/employees', E('Dup', 'ELI@flowbed.test'), 422);
  await refused('manager required', 'hana', '/employees', E('No Boss', 'nb@flowbed.test', ''), 422);
  await refused('only hr creates employees', 'max', '/employees', E('X', 'x@flowbed.test'), 403);
  await done('create employee', 'hana', '/employees', E('Nina New', 'nina@flowbed.test'));
  const fresh13 = async () => (await truth()).balances.find((b) => b.user_id === 13) ?? {};
  check('default balances', (await fresh13()).annual === 20 && (await fresh13()).sick === 10);
  check('manager stored', (await row('users', 13)).manager_id === 3);
  await done('new employee requests leave', 'nina', '/leave', L('Annual', '2026-02-09', '2026-02-10'));
  check('manager sees new request', !!(await d.rows('max', '/leave'))[9]);
  await done('hr adjusts balance', 'hana', '/employees/13/balance', { type: 'Annual', days: '25' });
  check('balance adjusted', (await fresh13()).annual === 25);
  await refused('employee cannot adjust balance', 'eli', '/employees/5/balance', { type: 'Annual', days: '99' }, 403);
  await done('deactivate', 'hana', '/employees/4/deactivate');
  check('deactivated cannot log in', !(await d.login('mia')));
  check('deactivated not in manager list', !(await d.options('hana', '/employees/new', 'Manager')).includes('Mia'));
  check('deactivated not in approvers', !(await d.rows('hana', '/employees', 'Approvers and assignees'))[4]);
  check('open requests stay visible', !!(await d.rows('ada', '/leave'))[8]);

  await fresh();
  await refused('end before start', 'eli', '/leave', L('Annual', '2026-02-20', '2026-02-18'), 422);
  await refused('over balance', 'eli', '/leave', L('Sick', '2026-05-04', '2026-05-29'), 422);
  await refused('pending requests reserve balance', 'eli', '/leave', L('Annual', '2026-05-04', '2026-05-27'), 422);
  await refused('overlap', 'eli', '/leave', L('Annual', '2026-02-03', '2026-02-05'), 422);
  await refused('weekend only', 'eli', '/leave', L('Annual', '2026-02-07', '2026-02-08'), 422);
  await refused('customer cannot request leave', 'cora', '/leave', L('Annual', '2026-05-04', '2026-05-05'), 403);
  await done('unpaid has no limit', 'eli', '/leave', L('Unpaid', '2026-06-01', '2026-07-31'));
  await done('friday to monday', 'eli', '/leave', L('Annual', '2026-02-13', '2026-02-16'));
  check('working days only', (await row('leave_requests', 10)).days === 2);
  await done('sick stored', 'eli', '/leave', L('Sick', '2026-03-16', '2026-03-17'));
  check('sick row exists', !!(await row('leave_requests', 11)));
  await refused('no self approval (manager)', 'max', '/leave/6/approve', {}, 403);
  await refused('no self rejection (manager)', 'max', '/leave/6/reject', {}, 403);
  await refused('other team manager', 'mia', '/leave/1/approve', {}, 403);
  await refused('employee cannot approve', 'eva', '/leave/1/approve', {}, 403);
  check('other manager sees no row', !(await d.rows('mia', '/leave'))[1]);
  check('employee sees own only', !(await d.rows('eli', '/leave'))[2]);
  check('other employee detail hidden', (await d.get('eva', '/leave/1')).status === 404);
  check('manager own row has no Approve', !(await d.act('max', '/leave', 6, 'Approve')).offered);
  check('manager approves', (await d.act('max', '/leave', 1, 'Approve')).ok);
  check('deducted once', (await row('balances', 5)).annual === 17);
  check('employee list shows Approved', (await d.rows('eli', '/leave', 'My leave requests'))[1]?.Status === 'Approved');
  check('no second Approve button', !(await d.act('max', '/leave', 1, 'Approve')).offered);
  await refused('approve twice', 'max', '/leave/1/approve', {}, 422);
  await refused('reject after approve', 'max', '/leave/1/reject', {}, 422);
  check('cancel approved', (await d.act('eli', '/leave', 1, 'Cancel')).ok);
  check('cancel restores', (await row('balances', 5)).annual === 20);
  await refused('cancel twice', 'eli', '/leave/1/cancel', {}, 422);
  await refused('cannot cancel others', 'eli', '/leave/2/cancel', {}, 403);
  await done('reject', 'max', '/leave/2/reject');
  check('reject does not deduct', (await row('balances', 6)).annual === 15);
  await done('approve unpaid', 'mia', '/leave/7/approve');
  check('unpaid not deducted', (await row('balances', 7)).annual === 20 && (await row('balances', 7)).sick === 10);
  await done('hr approves a manager', 'hana', '/leave/6/approve');
  await done('admin override', 'ada', '/leave/8/approve');
  check('override audited', (await truth()).audit_log.some((a) => a.note === 'override' && a.record_id === 8));
  check('requester notified on approve and reject', (await truth()).notifications.filter((n) => [5, 6].includes(n.user_id)).length === 2);
  check('audit has before and after', (await truth()).audit_log.every((a) => a.after_value !== ''));

  await fresh();
  await refused('own PO', 'eli', '/po/1/approve', {}, 403);
  await refused('manager own PO', 'max', '/po/7/approve', {}, 403);
  await refused('finance before manager', 'fay', '/po/2/approve', {}, 403);
  await refused('other team manager PO', 'mia', '/po/2/approve', {}, 403);
  await done('manager approves big PO', 'max', '/po/2/approve');
  check('needs finance', (await row('purchase_orders', 2)).status === 'Awaiting finance');
  await refused('manager cannot do finance step', 'max', '/po/2/approve', {}, 403);
  await done('finance approves', 'fay', '/po/2/approve');
  check('approved after finance', (await row('purchase_orders', 2)).status === 'Approved');
  await done('small PO manager only', 'max', '/po/1/approve');
  check('small approved', (await row('purchase_orders', 1)).status === 'Approved');
  await done('admin approves manager PO', 'ada', '/po/7/approve');
  await done('edit after approval', 'eva', '/po/2/edit', { item_1: 'Office chairs', qty_1: '10', price_1: '160' });
  const edited = await row('purchase_orders', 2);
  check('edit resets approvals', edited.status === 'Submitted' && edited.manager_approved_by === null && edited.total_cents === 160000);
  await refused('receipt before approval', 'eva', '/po/2/receive', { received_10: '1' }, 422);
  await refused('over receipt', 'eva', '/po/5/receive', { received_5: '4' }, 422);
  await refused('invoice before receipt', 'fay', '/po/5/invoice', { amount: '100' }, 422);
  await refused('pay without invoice', 'fay', '/po/5/pay', {}, 422);
  await done('partial receipt', 'eva', '/po/5/receive', { received_5: '1' });
  check('partially received', (await row('purchase_orders', 5)).status === 'Partially Received');
  await refused('invoice above received', 'fay', '/po/5/invoice', { amount: '200.01' }, 422);
  await done('invoice', 'fay', '/po/5/invoice', { amount: '200' });
  await refused('second invoice', 'fay', '/po/5/invoice', { amount: '1' }, 422);
  await done('pay', 'fay', '/po/5/pay');
  await refused('pay twice', 'fay', '/po/5/pay', {}, 422);
  await refused('cancel paid', 'eva', '/po/5/cancel', {}, 422);
  await done('cancel unpaid with invoice', 'eva', '/po/8/cancel');
  check('invoice cancelled with PO', (await row('invoices', 1)).status === 'Cancelled');
  await done('create PO', 'eli', '/po', { title: 'Two lines', item_1: 'A', qty_1: '10', price_1: '5', item_2: 'B', qty_2: '2', price_2: '40' });
  await done('submit PO', 'eli', '/po/10/submit');
  await done('remove line', 'eli', '/po/10/lines/12/remove');
  check('total recalculated', (await row('purchase_orders', 10)).total_cents === 5000);
  await refused('last line stays', 'eli', '/po/10/lines/11/remove', {}, 422);
  check('employee sees own POs only', !(await d.rows('eli', '/po'))[2]);

  await fresh();
  const C = (category, amount, date = '2026-01-12') => ({ category, amount, date, description: 'Dinner' });
  await refused('meals limit', 'eli', '/expenses', C('Meals', '107.26'), 422);
  await done('up to the limit', 'eli', '/expenses', C('Meals', '107.25'));
  await done('next month has a new limit', 'eli', '/expenses', C('Meals', '150', '2026-02-02'));
  await done('rejected does not use limit', 'ed', '/expenses', C('Other', '100'));
  await refused('three decimals', 'eli', '/expenses', C('Travel', '1.234'), 422);
  await refused('pay unapproved', 'fay', '/expenses/1/pay', {}, 422);
  await refused('pay rejected', 'fay', '/expenses/6/pay', {}, 422);
  await refused('approve own claim', 'max', '/expenses/8/approve', {}, 403);
  await refused('other team claim', 'mia', '/expenses/1/approve', {}, 403);
  await refused('only finance pays', 'max', '/expenses/4/pay', {}, 403);
  await done('approve claim', 'max', '/expenses/1/approve');
  check('amount unchanged', (await row('expense_claims', 1)).amount_cents === 12050);
  await done('pay claim', 'fay', '/expenses/1/pay');
  check('reimbursed adds exact amount', (await row('balances', 5)).reimbursed_cents === 14550);
  await refused('pay claim twice', 'fay', '/expenses/1/pay', {}, 422);
  await done('reject claim', 'max', '/expenses/2/reject');
  check('rejected not reimbursed', (await row('balances', 6)).reimbursed_cents === 0);

  await fresh();
  check('customer sees own tickets only', !(await d.rows('cora', '/tickets'))[2]);
  check('other ticket hidden', (await d.get('cora', '/tickets/2')).status === 404);
  check('employee has no tickets page', (await d.get('eli', '/tickets')).status === 404);
  await refused('reopen others', 'cora', '/tickets/4/reopen', {}, 403);
  await refused('reopen after 7 days', 'cora', '/tickets/5/reopen', {}, 422);
  await refused('reopen closed', 'cal', '/tickets/6/reopen', {}, 422);
  await refused('resolve unassigned', 'alan', '/tickets/1/resolve', { note: 'x' }, 403);
  await done('assign', 'alan', '/tickets/1/assign');
  check('in progress', (await row('tickets', 1)).status === 'In Progress');
  await refused('resolve without note', 'alan', '/tickets/1/resolve', { note: '  ' }, 422);
  await done('escalate', 'alan', '/tickets/1/escalate');
  const up = await row('tickets', 1);
  check('escalation changes priority and assignee', up.priority === 'High' && up.assignee_id === 1);
  const open = await d.stat('alan', '/', 'My open tickets');
  await done('resolve', 'alan', '/tickets/3/resolve', { note: 'Fixed' });
  check('resolved leaves open count', (await d.stat('alan', '/', 'My open tickets')) === open - 1);
  await done('reopen in time', 'cal', '/tickets/4/reopen');
  const back = await row('tickets', 4);
  check('reopened to queue', back.status === 'Open' && back.assignee_id === null);
  check('history kept', (await truth()).ticket_notes.some((n) => n.ticket_id === 4));
  await refused('only admin closes', 'alan', '/tickets/3/close', {}, 403);
  await done('admin closes', 'ada', '/tickets/3/close');

  await fresh();
  for (const path of ['/leave/1/approve', '/leave/1/reject', '/po/1/approve', '/po/8/cancel', '/expenses/1/approve',
    '/expenses/4/pay', '/tickets/4/close', '/employees/5/deactivate', '/leave']) {
    await refused(`auditor ${path}`, 'aud', path, L('Annual', '2026-05-04', '2026-05-05'), 403);
  }
  for (const path of ['/leave', '/po', '/expenses', '/tickets', '/employees']) {
    const page = await d.open('aud', path);
    check(`auditor has no buttons on ${path}`, (await page.locator('main button').count()) === 0);
  }
  for (const who of ['max', 'mia', 'ada', 'hana', 'fay']) {
    const count = await d.stat(who, '/', 'Pending my approval');
    check(`pending count ${who}`, count === (await d.count(who, '/', 'Pending my approval')));
  }
  check('UI refusal shows a message', (await leave(d)).ok === false);
  return failures;

  async function leave(d) {
    const r = await d.submit('eli', '/leave/new', 'Submit leave request',
      { Type: 'Annual', 'Start date': '2026-02-20', 'End date': '2026-02-18', Reason: 'Trip' });
    return { ok: !(r.offered && !r.ok && r.text.includes('End date')) };
  }
}

// Visit every page reachable by links for every role: no errors, no dead links.
export async function crawl(d) {
  const failures = [];
  for (const who of ['ada', 'hana', 'max', 'mia', 'eli', 'eva', 'ed', 'fay', 'alan', 'cora', 'cal', 'aud']) {
    const seen = new Set(['/']), queue = ['/'], began = Date.now();
    while (queue.length) {
      const path = queue.shift();
      const res = await d.get(who, path);
      if (res.status !== 200) { failures.push(`${who}: ${path} -> ${res.status}`); continue; }
      const page = await d.open(who, path);
      const links = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
      for (const href of links) if (!seen.has(href)) { seen.add(href); queue.push(href); }
    }
    if (process.env.VERBOSE) console.log(`  crawled ${who}: ${seen.size} pages ${Date.now() - began} ms`);
  }
  return failures;
}
