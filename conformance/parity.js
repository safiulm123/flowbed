// npm run parity — one fixed action list against every implementation, in clean mode and with each single bug.
// Response codes, truth dumps and what each role's pages show must be identical.
import { createHash } from 'node:crypto';
import { BUGS, IMPLS, start } from './lib/server.js';

const L = (type, start_date, end_date) => ({ type, start_date, end_date, reason: 'Trip' });
const X = (category, amount, date = '2026-01-12') => ({ category, amount, date, description: 'Dinner' });
const E = (name, email) => ({ name, email, manager_id: '3', role: 'employee' });
const ACTIONS = [
  ['hana', '/employees', E('Nina New', 'nina@flowbed.test')], ['nina', '/leave', L('Annual', '2026-02-09', '2026-02-10')],
  ['hana', '/employees', E('Dup Eli', 'eli@flowbed.test')], ['hana', '/employees/7/balance', { type: 'Sick', days: '4' }],
  ['max', '/leave/6/approve'], ['mia', '/leave/1/approve'], ['max', '/leave/1/approve'], ['max', '/leave/1/approve'],
  ['eli', '/leave/1/cancel'], ['max', '/leave/2/reject'], ['eli', '/leave/4/cancel'],
  ['eli', '/leave', L('Annual', '2026-02-20', '2026-02-18')], ['eli', '/leave', L('Sick', '2026-05-04', '2026-05-29')],
  ['eli', '/leave', L('Annual', '2026-02-13', '2026-02-16')], ['eli', '/leave', L('Annual', '2026-02-13', '2026-02-16')],
  ['eli', '/leave', L('Sick', '2026-03-16', '2026-03-17')], ['eli', '/leave', L('Unpaid', '2026-07-06', '2026-07-07')],
  ['ada', '/leave/8/approve'],
  ['eli', '/po/1/approve'], ['max', '/po/2/approve'], ['fay', '/po/2/approve'], ['max', '/po/1/reject'],
  ['eva', '/po/5/edit', { item_1: 'Monitors', qty_1: '3', price_1: '300' }], ['ed', '/po/6/receive', { received_6: '9' }],
  ['fay', '/po/6/invoice', { amount: '100' }], ['max', '/po/5/approve'], ['eva', '/po/5/receive', { received_10: '1' }],
  ['fay', '/po/3/invoice', { amount: '50' }], ['fay', '/po/8/pay'], ['fay', '/po/8/pay'], ['eva', '/po/8/cancel'], ['ed', '/po/9/cancel'],
  ['eli', '/po', { title: 'Supplies', item_1: 'Paper', qty_1: '10', price_1: '5', item_2: 'Toner', qty_2: '2', price_2: '40' }],
  ['eli', '/po/10/submit'], ['eli', '/po/10/lines/12/remove'],
  ['eli', '/expenses', X('Meals', '140.00')], ['fay', '/expenses/2/pay'], ['max', '/expenses/1/approve'], ['fay', '/expenses/1/pay'],
  ['max', '/expenses/2/reject'], ['fay', '/expenses/4/pay'], ['fay', '/expenses/4/pay'], ['max', '/expenses/8/approve'],
  ['cal', '/tickets/4/reopen'], ['cora', '/tickets/5/reopen'], ['alan', '/tickets/1/assign'], ['alan', '/tickets/1/escalate'],
  ['alan', '/tickets/3/resolve', { note: '' }], ['alan', '/tickets/3/resolve', { note: 'Fixed' }], ['ada', '/tickets/7/close'],
  ['cora', '/tickets', { subject: 'New problem', description: 'Details', priority: 'Low' }],
  ['aud', '/leave/3/approve'], ['aud', '/po/3/approve'], ['aud', '/tickets/1/assign'],
  ['max', '/leave/3/approve'], ['hana', '/employees/4/deactivate'], ['mia', '/leave/7/approve'], ['ada', '/po/7/approve'],
  // Last on purpose: L12 is only visible until the next action.
  ['ada', '/leave/3/approve'],
];
const PEOPLE = ['ada', 'hana', 'max', 'mia', 'eli', 'eva', 'ed', 'fay', 'alan', 'cora', 'aud', 'nina'];
const PAGES = ['/', '/employees', '/employees/new', '/employees/13', '/leave', '/leave/1', '/po', '/po/5', '/po/8', '/po/10',
  '/expenses', '/expenses/1', '/tickets', '/tickets/2', '/tickets/3', '/balances', '/notifications', '/audit'];

// What a page shows, independent of each stack's markup.
function shown(html) {
  const main = /<main[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
  const clean = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim();
  const all = (re) => [...main.matchAll(re)].map((m) => m[1]);
  return {
    heading: all(/<h1[^>]*>([\s\S]*?)<\/h1>/g).map(clean),
    cells: all(/<(?:th|td|dt|dd|strong|label|h2)(?:\s[^>]*)?>([\s\S]*?)<\/(?:th|td|dt|dd|strong|label|h2)>/g)
      .filter((c) => !c.includes('<form')).map(clean),
    actions: all(/<form[^>]*?\saction="([^"]+)"/g),
  };
}

// Never wait for ever, and never reuse a connection to a server that has since been restarted.
const call = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(20000),
  headers: { Connection: 'close', ...options.headers } });

async function run(server) {
  await server.reset();
  const cookies = {};
  const post = (path, form, cookie) => call(server.base + path, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie && { Cookie: cookie }) },
    body: new URLSearchParams(form).toString() });
  const login = async (who) => {
    const res = await post('/login', { email: `${who}@flowbed.test`, password: 'Flowbed!2026' });
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    if (cookie) cookies[who] = cookie;
    return cookie;
  };
  const record = { codes: [], errors: [] };
  for (const [who, path, form = {}] of ACTIONS) {
    const res = await post(path, form, cookies[who] ?? (await login(who)));
    record.codes.push(`${who} ${path} ${res.status}`);
    if (res.status >= 500) record.errors.push(`${res.status} POST ${path}`);
    await res.arrayBuffer();
  }
  record.truth = await server.truth();
  record.pages = {};
  for (const who of PEOPLE) {
    const cookie = await login(who);
    record.codes.push(`login ${who} ${!!cookie}`);
    if (!cookie) continue;
    for (const path of PAGES) {
      const res = await call(server.base + path, { headers: { Cookie: cookie }, redirect: 'manual' });
      if (res.status >= 500) record.errors.push(`${res.status} GET ${path}`);
      const view = res.status === 200 ? shown(await res.text()) : null;
      record.pages[`${who} ${path}`] = `${res.status} ${JSON.stringify(view)}`;
    }
  }
  return record;
}

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
let failures = 0, baseline = null;
for (const mode of ['', ...BUGS.map((b) => b.id), 'all']) {
  const records = {};
  for (const impl of IMPLS) {
    const server = await start(impl, mode);
    records[impl] = await run(server);
    await server.stop();
  }
  const [reference, ...rest] = IMPLS;
  const problems = [];
  for (const impl of IMPLS) records[impl].errors.forEach((e) => problems.push(`${impl}: ${e}`));
  for (const impl of rest) {
    const a = records[reference], b = records[impl];
    if (a.truth !== b.truth) problems.push(`${impl}: truth dump differs from ${reference}`);
    a.codes.forEach((c, i) => { if (c !== b.codes[i]) problems.push(`${impl}: "${b.codes[i]}" vs ${reference} "${c}"`); });
    for (const key of Object.keys(a.pages)) {
      if (a.pages[key] !== b.pages[key]) problems.push(`${impl}: page ${key}\n      ${reference}: ${a.pages[key]}\n      ${impl}: ${b.pages[key]}`);
    }
  }
  const view = records[reference].truth + JSON.stringify(records[reference].pages);
  baseline ??= view;
  // A bug that changes nothing here is not covered by this action list.
  if (mode && view === baseline) problems.push(`${mode} has no visible effect on this action list`);
  failures += problems.length;
  console.log(`${(mode || 'clean').padEnd(6)} truth ${IMPLS.map((i) => hash(records[i].truth)).join(' ')}  ${problems.length ? 'DIFFERENT' : 'identical'}`);
  problems.slice(0, 4).forEach((p) => console.log('    ' + p.slice(0, 900)));
}
console.log(failures ? `\nParity FAILED: ${failures} difference(s)` : `\nParity passed: ${IMPLS.join(', ')} are identical in every mode`);
process.exit(failures ? 1 : 0);
