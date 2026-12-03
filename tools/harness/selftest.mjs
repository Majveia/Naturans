// Verify the verifiers: every check must flag its seeded defect and pass its clean twin.
//   node tools/harness/selftest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderShots, SETS } from './shots.mjs';
import { evaluate } from './report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'naturans-selftest-'));

const stats = await renderShots({ iter: 'selftest', shots: SETS.selftest, out, quiet: true });
execFileSync('python3', [path.join(ROOT, 'tools/harness/metrics.py'), out], { stdio: 'inherit' });
const rep = evaluate(out);

const rows = [];
let ok = true;
for (const name of SETS.selftest) {
  const exp = stats.shots[name].meta.expect;
  const c = rep.shots[name].checks;
  for (const [k, want] of Object.entries(exp)) {
    let got;
    if (k === 'banding') got = !c.banding.pass;
    else if (k === 'haze') got = !c.black.pass;
    else if (k === 'pop') got = c.pop ? !c.pop.pass : false;
    else if (k === 'phoneBudget') got = c.budget_phone ? c.budget_phone.pass : null;
    else if (k === 'ui') got = c.ui.pass;
    else if (k === 'exposure') got = c.exposure.pass;
    const pass = got === want;
    ok = ok && pass;
    const detail = { banding: c.banding.detail, haze: c.black.detail, pop: c.pop?.detail || `worst/frame=${c.pop?.worstPerFrame?.toFixed?.(2)}`, phoneBudget: `gpu≈${c.budget_phone?.gpuMs}ms`, ui: c.ui?.detail, exposure: c.exposure?.detail }[k];
    rows.push(`${pass ? 'PASS' : 'FAIL'}  ${name.padEnd(20)} ${k}: expected ${want}, got ${got}  ${detail || ''}`);
  }
}
console.log(rows.join('\n'));
fs.writeFileSync(path.join(ROOT, 'tools/harness/selftest-last.txt'), rows.join('\n') + `\n\n${new Date().toISOString()}\n`);
console.log(ok ? '\nSELFTEST: all checks catch their seeded defects.' : '\nSELFTEST: FAILED');
process.exit(ok ? 0 : 1);
