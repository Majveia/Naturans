// Keep or revert an iteration, then regenerate SCOREBOARD.md.
//
// Rule (see DECISIONS.md D-001): keep iff invariants pass, no gate that passed in the last kept build
// fails now, no budget gets worse by more than 5 %, and the blind critic prefers the new build.
//   node tools/harness/decide.mjs --iter 004 [--round 4] [--base 003]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { writeScoreboard, loadLog, saveLog } from './scoreboard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const a = process.argv.slice(2);
const opt = (k, d = null) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const iter = opt('--iter');
const round = opt('--round');
const L = loadLog();
const base = opt('--base') || [...L.iterations].reverse().find((x) => x.kept && x.iter !== iter)?.iter || null;
const rep = JSON.parse(fs.readFileSync(path.join(ROOT, 'shots', iter, 'report.json'), 'utf8'));
const baseRep = base ? JSON.parse(fs.readFileSync(path.join(ROOT, 'shots', base, 'report.json'), 'utf8')) : null;
const reasons = [];
if (rep.testsPass === false) reasons.push('invariants fail');
const flat = (r) => {
  const m = {};
  for (const [s, v] of Object.entries(r.shots)) for (const [c, x] of Object.entries(v.checks)) m[`${s}.${c}`] = x;
  return m;
};
const now = flat(rep), before = baseRep ? flat(baseRep) : {};
for (const [k, v] of Object.entries(before)) {
  if (!(k in now)) continue;
  if (v.pass && !now[k].pass) reasons.push(`regressed ${k}: ${now[k].detail}`);
  if (k.includes('.budget_')) {
    for (const m of ['gpuMs', 'jsMs']) if (v[m] && now[k][m] > v[m] * 1.05 && now[k][m] > 1) reasons.push(`${k}.${m} ${v[m]}→${now[k][m]}`);
  }
}
let critic = null;
if (round) {
  const rr = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/critic/rounds', `r${round}.json`), 'utf8'));
  critic = rr.outcome || null;
  if (!critic) reasons.push('critic verdict missing');
  else if (rr.old && critic.winner !== 'new') reasons.push(`critic preferred ${critic.winner}`);   // score-only rounds have no old set
}
const kept = base === null ? rep.testsPass !== false : reasons.length === 0;
const failing = Object.entries(now).filter(([, v]) => !v.pass).map(([k]) => k);
const entry = {
  iter, base, round: round ? +round : null, date: new Date().toISOString(), kept, reasons, failing,
  critic, gatesPass: rep.pass, testsPass: rep.testsPass,
  frame: Object.fromEntries(Object.entries(now).filter(([k]) => k.includes('.budget_')).map(([k, v]) => [k, { gpuMs: v.gpuMs, jsMs: v.jsMs, calls: v.calls }])),
};
L.iterations = L.iterations.filter((x) => x.iter !== iter);
L.iterations.push(entry);
saveLog(L);
writeScoreboard();
// Kept iterations are archived as JPEG (committed); full PNGs stay local.
if (kept) spawnSync('python3', [path.join(ROOT, 'tools/harness/archive.py'), path.join(ROOT, 'shots', iter)], { stdio: 'inherit' });
console.log(JSON.stringify({ iter, kept, reasons }, null, 1));
