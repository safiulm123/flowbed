// npm run score -- --impl python findings.json [--bugs L01,P03|all] [--url http://localhost:4103]
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const options = {}, files = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) options[argv[i].slice(2)] = argv[++i];
  else files.push(argv[i]);
}
const impl = options.impl;
const PORTS = { php: 4101, nextjs: 4102, python: 4103 };
if (!PORTS[impl] || files.length !== 1) {
  console.error('usage: npm run score -- --impl php|nextjs|python [--bugs L01,P03|all] findings.json');
  process.exit(2);
}
const bugs = JSON.parse(fs.readFileSync(new URL('../spec/bugs.json', import.meta.url)));
const findings = JSON.parse(fs.readFileSync(path.resolve(process.env.INIT_CWD || process.cwd(), files[0])));
if (!Array.isArray(findings)) throw new Error('findings.json must be an array of {flow, stage, summary, evidence?}');

let activeIds;
if (options.bugs) {
  const wanted = options.bugs.toUpperCase();
  activeIds = wanted === 'ALL' ? bugs.map((b) => b.id) : wanted === 'NONE' ? [] : wanted.split(',');
} else {
  const url = `${options.url || `http://localhost:${PORTS[impl]}`}/__truth/bugs?token=${process.env.FLOWBED_TRUTH_TOKEN || 'flowbed-truth'}`;
  try {
    activeIds = (await (await fetch(url)).json()).bugs;
  } catch {
    console.error(`Cannot read the active bugs from ${url}. Start the implementation or pass --bugs.`);
    process.exit(2);
  }
}
const active = bugs.filter((b) => activeIds.includes(b.id));

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const FLOWS = {
  onboarding: 'onboarding', 'employee onboarding': 'onboarding', employees: 'onboarding', leave: 'leave',
  'purchase order': 'purchase_order', 'purchase orders': 'purchase_order', po: 'purchase_order',
  expense: 'expense', 'expense claim': 'expense', expenses: 'expense', ticket: 'ticket', tickets: 'ticket',
  'support ticket': 'ticket', 'cross cutting': 'cross_cutting', crosscutting: 'cross_cutting',
};
const STAGES = {
  create: 'create edit', edit: 'create edit', 'create edit': 'create edit', approve: 'approval', reject: 'rejection',
  cancel: 'cancellation', pay: 'payment', 'goods receipt': 'receipt', receive: 'receipt', 'read only': 'read only access',
  notifications: 'notification', 'audit log': 'audit', escalate: 'escalation', resolve: 'resolution',
};
const flow = (s) => FLOWS[norm(s)] ?? norm(s);
const stage = (s) => STAGES[norm(s)] ?? norm(s);

const STOP = new Set(('a an and are as at be been but by can could did do does even for from had has have if in into is it its not no of on or ' +
  'one own should so still than that the their then there these they this to was were when which while who with will would after before user').split(' '));
const stemOf = (w) => (w.length > 4 ? w.replace(/(ations?|ions?|ing|ed|es|s|e)$/, '') : w.replace(/s$/, ''));
const words = (s) => new Set(norm(s).split(' ').filter((w) => w && !STOP.has(w)).map(stemOf));

const bugWords = new Map(active.map((b) => [b.id, words(`${b.title} ${b.description} ${b.keywords.join(' ')}`)]));
const pairs = [];
findings.forEach((f, i) => {
  const mine = words(`${f.summary ?? ''} ${f.evidence ? JSON.stringify(f.evidence) : ''}`);
  for (const b of active) {
    // Cross-cutting bugs show up inside any flow, so only their stage has to match.
    const sameFlow = b.flow === 'cross_cutting' || flow(f.flow) === b.flow;
    if (!sameFlow || stage(f.stage) !== stage(b.stage)) continue;
    const shared = [...mine].filter((w) => bugWords.get(b.id).has(w));
    if (shared.length >= 2) pairs.push({ i, bug: b, shared, score: shared.length / Math.sqrt(bugWords.get(b.id).size) });
  }
});
pairs.sort((a, b) => b.score - a.score || a.i - b.i || a.bug.id.localeCompare(b.bug.id));
const usedFinding = new Set(), found = new Map();
for (const p of pairs) {
  if (usedFinding.has(p.i) || found.has(p.bug.id)) continue;
  usedFinding.add(p.i);
  found.set(p.bug.id, p);
}

console.log(`Implementation: ${impl}\nActive bugs: ${active.length}  Findings: ${findings.length}`);
console.log('Matching rule: same flow (any flow for cross-cutting bugs) + same stage + at least 2 shared keywords; one finding per bug, best overlap first.\n');
console.log('Pairings:');
for (const [id, p] of [...found].sort()) {
  console.log(`  finding ${p.i + 1} -> ${id} (${p.bug.flow} / ${p.bug.stage}; shared: ${p.shared.join(', ')})`);
}
const duplicates = [], falsePositives = [];
findings.forEach((f, i) => {
  if (usedFinding.has(i)) return;
  const again = pairs.find((p) => p.i === i);
  (again ? duplicates : falsePositives).push({ i, f, again });
});
for (const d of duplicates) console.log(`  finding ${d.i + 1} -> duplicate of ${d.again.bug.id} (not counted)`);
for (const x of falsePositives) console.log(`  finding ${x.i + 1} -> FALSE POSITIVE: ${x.f.flow} / ${x.f.stage}: ${x.f.summary}`);

const missed = active.filter((b) => !found.has(b.id));
console.log(`\nDetected (${found.size}): ${[...found.keys()].sort().join(' ') || '-'}`);
console.log(`Missed (${missed.length}): ${missed.map((b) => b.id).join(' ') || '-'}`);
console.log(`False positives: ${falsePositives.length}   Duplicates: ${duplicates.length}`);
console.log(`Detection rate: ${active.length ? ((100 * found.size) / active.length).toFixed(1) + '%' : 'n/a (clean mode)'}`);
for (const key of ['difficulty', 'family', 'flow']) {
  console.log(`\nBy ${key}:`);
  for (const value of [...new Set(active.map((b) => b[key]))].sort()) {
    const group = active.filter((b) => b[key] === value);
    console.log(`  ${value.padEnd(24)} ${group.filter((b) => found.has(b.id)).length}/${group.length}`);
  }
}
console.log(`\nBy implementation:\n  ${impl.padEnd(24)} ${found.size}/${active.length}, ${falsePositives.length} false positive(s)`);
if (!active.length) console.log(findings.length ? '\nClean mode: every finding is a false positive.' : '\nClean mode: zero findings, as required.');
