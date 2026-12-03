// One iteration of the loop: render golden shots → image metrics → invariants → gates → blind critic
// round prepared. The keep/revert decision is taken by decide.mjs once the critic has answered.
//
//   node tools/harness/iterate.mjs --iter 004 [--prev 003] [--round 4] [--set all] [--no-pop] [--no-tests]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderShots } from './shots.mjs';
import { evaluate, toMarkdown } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const a = process.argv.slice(2);
const opt = (k, d = null) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const has = (k) => a.includes(k);
const iter = opt('--iter');
if (!iter) { console.error('--iter required'); process.exit(2); }
const prev = opt('--prev');
const round = opt('--round');
const set = opt('--set', 'all');
const out = path.join(ROOT, 'shots', iter);
const scratch = process.env.CRITIC_DIR || path.join(ROOT, '.critic');
const t0 = Date.now();

const log = (...m) => console.log(`[iterate ${iter}]`, ...m);
log('rendering', set);
await renderShots({ iter, set, out, pop: !has('--no-pop'), timing: !has('--no-timing'), quiet: false });
log('metrics');
const met = spawnSync('python3', [path.join(ROOT, 'tools/harness/metrics.py'), out, '--contact', 'signature'], { stdio: 'inherit' });
if (met.status !== 0) { console.error('metrics failed'); process.exit(1); }

let tests = null;
if (!has('--no-tests')) {
  log('invariants');
  // Unit invariants only (test/*.test.mjs); browser e2e tests (test/e2e) run via `npm run e2e`.
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/*.test.mjs'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const outp = (r.stdout || '') + (r.stderr || '');
  const passN = +(outp.match(/^# pass (\d+)/m) || [0, 0])[1];
  const failN = +(outp.match(/^# fail (\d+)/m) || [0, 0])[1];
  const lines = outp.split('\n').filter((l) => /^(ok|not ok) /.test(l.trim()));
  tests = { pass: r.status === 0 && failN === 0, passed: passN, failed: failN, lines };
  fs.writeFileSync(path.join(out, 'tests.json'), JSON.stringify(tests, null, 1));
}
const rep = evaluate(out, { tests });
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(rep, null, 1));
fs.writeFileSync(path.join(out, 'report.md'), toMarkdown(rep));
log('gates', rep.pass ? 'PASS' : 'FAIL');

let critic = null;
if (prev && round) {
  const dir = path.join(scratch, `r${round}`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/critic/prepare.mjs'), '--round', round, '--new', path.relative(ROOT, out), '--old', path.join('shots', prev), '--dir', dir], { encoding: 'utf8' });
  critic = { round, prompt: (r.stdout || '').trim() };
  log('critic round prepared:', critic.prompt);
}
const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
const dirty = spawnSync('git', ['status', '--porcelain', 'src'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim().length > 0;
const summary = { iter, prev, round: round ? +round : null, date: new Date().toISOString(), commit: commit + (dirty ? '+wip' : ''), seconds: Math.round((Date.now() - t0) / 1000), gatesPass: rep.pass, testsPass: tests ? tests.pass : null, critic };
fs.writeFileSync(path.join(out, 'iteration.json'), JSON.stringify(summary, null, 1));
log('done in', summary.seconds, 's');
