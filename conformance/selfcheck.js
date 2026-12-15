// npm run selfcheck -- --impl python|php|nextjs|all [--bug L01]
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { BUGS, IMPLS, start } from './lib/server.js';
import { Driver } from './lib/driver.js';
import { SCENARIOS, diff, allowed } from './lib/scenarios.js';
import { cleanRules, crawl } from './lib/rules.js';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const impls = arg('impl', 'all') === 'all' ? IMPLS : [arg('impl')];
const only = arg('bug');
const bugs = BUGS.map((b) => b.id).filter((id) => !only || only.split(',').includes(id));
const browser = await chromium.launch();
const results = {}, summary = [], dumps = {};
let failed = 0;
const fail = (message) => { failed++; console.log('  FAIL ' + message); };

async function play(server, id) {
  const driver = new Driver(browser, server);
  await server.reset();
  let symptom = false, error = null;
  try {
    symptom = await SCENARIOS[id].run(driver);
  } catch (e) {
    error = e.message.split('\n')[0];
  }
  await driver.close();
  return { symptom, error, truth: await server.truth(), problems: driver.problems };
}

for (const impl of impls) {
  console.log(`\n== ${impl}`);
  const clean = {};
  let server = await start(impl);

  // Reset is byte identical and fast.
  await server.reset();
  const first = await server.truth();
  const began = Date.now();
  await server.reset();
  const took = Date.now() - began;
  if ((await server.truth()) !== first) fail('reset does not restore identical state');
  if (took > 3000) fail(`reset took ${took} ms`);
  const seedHash = createHash('sha256').update(first).digest('hex').slice(0, 16);
  console.log(`seed state sha256 ${seedHash}, reset ${took} ms`);

  for (const id of bugs) {
    clean[id] = await play(server, id);
    const c = clean[id];
    if (c.error) fail(`${id} clean: ${c.error}`);
    if (c.symptom) fail(`${id} symptom visible in clean mode`);
    c.problems.forEach((p) => fail(`${id} clean: ${p}`));
  }
  if (!only) {
    await server.reset();
    const driver = new Driver(browser, server);
    const broken = await cleanRules(driver, server);
    broken.forEach((f) => fail(`rule: ${f}`));
    await driver.close();
    await server.reset();
    driver.expect404 = true;
    const dead = await crawl(driver);
    dead.forEach((f) => fail(`crawl: ${f}`));
    await driver.close();
    // Intentional 404 probes are expected in the rules run.
    driver.problems.filter((p) => !/status of 404/.test(p)).forEach((p) => fail(`clean: ${p}`));
    summary.push(`${impl} clean rules + crawl: ${broken.length + dead.length ? 'FAILED' : 'passed'}`);
  }
  await server.stop();

  for (const id of bugs) {
    server = await start(impl, id);
    const r = await play(server, id);
    await server.stop();
    const stray = diff(clean[id].truth, r.truth).filter((p) => !allowed(p, SCENARIOS[id].may));
    if (r.error) fail(`${id}: ${r.error}`);
    if (!r.symptom) fail(`${id} not triggered`);
    if (stray.length) fail(`${id} collateral changes: ${stray.join(', ')}`);
    r.problems.forEach((p) => fail(`${id}: ${p}`));
    (results[id] ??= {})[impl] = {
      triggered: r.symptom && !r.error && !stray.length,
      clean: !clean[id].symptom && !clean[id].error,
    };
    (dumps[id] ??= {})[impl] = [clean[id].truth, r.truth];
    process.stdout.write(`${id} ${results[id][impl].triggered ? 'ok' : 'FAIL'}  `);
  }
  console.log();

  if (!only) {
    server = await start(impl, 'all');
    const problems = [], masked = [];
    for (const id of bugs) {
      const r = await play(server, id);
      problems.push(...r.problems);
      if (!r.symptom) masked.push(id);
    }
    await server.reset();
    const driver = new Driver(browser, server);
    const dead = await crawl(driver);
    await driver.close();
    await server.stop();
    const all = [...problems, ...driver.problems, ...dead].filter((p) => !/status of 404/.test(p));
    all.forEach((p) => fail(`all bugs: ${p}`));
    summary.push(`${impl} all-bugs stability: ${all.length ? 'FAILED' : 'passed'}`);
    summary.push(`${impl} with all bugs on, single-bug script cannot see: ${masked.join(' ') || 'none'}`);
  }
}
await browser.close();

const cell = (r) => (r ? `${r.triggered ? 'yes' : 'NO '} / ${r.clean ? 'yes' : 'NO '}` : '-');
const lines = ['bug  | ' + impls.map((i) => i.padEnd(11)).join(' | '), '     | ' + impls.map(() => 'trig / clean').join(' | ')];
for (const id of bugs) lines.push(`${id}  | ` + impls.map((i) => cell(results[id]?.[i]).padEnd(11)).join(' | '));
console.log('\n' + lines.join('\n') + '\n\n' + summary.join('\n'));

if (impls.length > 1) {
  const differ = bugs.filter((id) => new Set(impls.map((i) => dumps[id][i].join('\n'))).size > 1);
  console.log(`truth dumps across implementations: ${differ.length ? 'DIFFER for ' + differ.join(' ') : 'identical'}`);
  failed += differ.length;
}
console.log(failed ? `\n${failed} problem(s)` : '\nAll checks passed');
if (!only) writeFileSync(new URL('./last-selfcheck.txt', import.meta.url), lines.join('\n') + '\n\n' + summary.join('\n') + '\n');
process.exit(failed ? 1 : 0);
