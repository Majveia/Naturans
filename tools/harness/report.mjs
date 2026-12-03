// Apply gates.json to stats.json + metrics.json (+ optional test results) → report.json / report.md.
//   node tools/harness/report.mjs shots/<iter> [--tests test-results.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GATES = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/harness/gates.json'), 'utf8'));

export function evaluate(dir, { tests = null } = {}) {
  const stats = JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8'));
  const metrics = JSON.parse(fs.readFileSync(path.join(dir, 'metrics.json'), 'utf8'));
  const shots = {};
  let allPass = true;
  for (const [name, rec] of Object.entries(stats.shots)) {
    const m = metrics[name] || [];
    const checks = {};
    const voidShot = !!rec.meta.void;
    // OLED: void shots must show real #000; no shot may show a low-level veil (dark-pixel mode > 0).
    const hazeImgs = m.filter((x) => x.black.darkFrac >= GATES.black.hazeDarkMinFrac && x.black.darkMode > 0);
    const voidFail = voidShot ? m.filter((x) => x.black.zeroFrac < GATES.black.voidZeroFracMin) : [];
    checks.black = { pass: hazeImgs.length === 0 && voidFail.length === 0,
      detail: hazeImgs.length || voidFail.length ? `haze:${hazeImgs.map((x) => x.file).join(',')} void:${voidFail.map((x) => `${x.file}(${(x.black.zeroFrac * 100).toFixed(1)}%)`).join(',')}` : '' };
    const dead = m.filter((x) => x.clip.p999 !== undefined && x.clip.p999 < GATES.exposure.minP999);
    const blown = m.filter((x) => x.clip.clipFrac > GATES.exposure.maxClipFrac);
    checks.exposure = { pass: dead.length === 0 && blown.length === 0,
      detail: [...dead.map((x) => `${x.file}:dead(p99.9=${x.clip.p999})`), ...blown.map((x) => `${x.file}:clip ${(x.clip.clipFrac * 100).toFixed(1)}%`)].join(',') };
    const bandImgs = m.filter((x) => x.banding.area >= GATES.banding.minArea && x.banding.score > GATES.banding.scoreMax);
    checks.banding = { pass: bandImgs.length === 0, detail: bandImgs.map((x) => `${x.file}:${x.banding.score.toFixed(2)}@${(x.banding.area * 100).toFixed(1)}%`).join(',') };
    if (rec.pop) {
      checks.pop = { pass: rec.pop.pops.length === 0, detail: rec.pop.pops.slice(0, 5).map((p) => `t=${p.t.toFixed(3)} excess=${p.blockMax.toFixed(1)}@(${p.blockX},${p.blockY})`).join('; '),
        worstPerFrame: rec.pop.worstPerFrame, renders: rec.pop.renders };
    }
    if (rec.ui) {
      const vis = rec.ui.rects.filter((r) => r.visible);
      const area = vis.reduce((a, r) => a + r.w * r.h, 0) / (rec.ui.vw * rec.ui.vh);
      const smallTouch = rec.ui.rects.filter((r) => r.touch && (r.w < GATES.ui.minTouchPx || r.h < GATES.ui.minTouchPx));
      checks.ui = { pass: area <= GATES.ui.maxCoverage && smallTouch.length === 0, coverage: +area.toFixed(4),
        detail: `${(area * 100).toFixed(2)}% visible${smallTouch.length ? `; touch<44px: ${smallTouch.map((r) => `${r.role}(${r.w}x${r.h})`).join(',')}` : ''}` };
    }
    // A gate that was not run cannot pass (partial runs such as --no-timing / --no-pop are marked).
    if (rec.meta.pop && !rec.pop) checks.pop = { pass: false, detail: 'not run' };
    if ((rec.meta.timing || []).length && !Object.keys(rec.timing || {}).length) {
      for (const tier of Object.keys(GATES.tiers)) checks[`budget_${tier}`] = { pass: false, detail: 'not measured' };
    }
    for (const [tier, t] of Object.entries(rec.timing || {})) {
      const g = GATES.tiers[tier];
      const fails = [];
      if (t.maxModelGpuMs > g.targetMs) fails.push(`gpu≈${t.maxModelGpuMs}ms>${g.targetMs}`);
      if (t.maxJsMs > g.maxJsMs) fails.push(`js=${t.maxJsMs}ms>${g.maxJsMs}`);
      if (t.maxCalls > g.maxCalls) fails.push(`calls=${t.maxCalls}>${g.maxCalls}`);
      if (t.maxTriangles > g.maxTriangles) fails.push(`tris=${t.maxTriangles}>${g.maxTriangles}`);
      checks[`budget_${tier}`] = { pass: fails.length === 0, detail: fails.join(', '), gpuMs: t.maxModelGpuMs, jsMs: t.maxJsMs, calls: t.maxCalls, triangles: t.maxTriangles };
    }
    const pass = Object.values(checks).every((c) => c.pass);
    allPass = allPass && pass;
    shots[name] = { pass, checks };
  }
  const consoleErrors = stats.consoleErrors || [];
  if (consoleErrors.length) allPass = false;
  let testsPass = null;
  if (tests) {
    testsPass = tests.pass;
    allPass = allPass && tests.pass;
  }
  return { iter: stats.iter, date: stats.date, pass: allPass, testsPass, consoleErrors, calibration: stats.calibration, shots };
}

export function toMarkdown(rep) {
  const cols = ['black', 'banding', 'exposure', 'pop', 'ui', 'budget_desktop', 'budget_phone'];
  let md = `# Report ${rep.iter} — ${rep.pass ? 'PASS' : 'FAIL'}\n\n`;
  md += `| shot | ${cols.join(' | ')} | desktop gpu≈ms | phone gpu≈ms |\n|---|${cols.map(() => '---').join('|')}|---|---|\n`;
  for (const [name, s] of Object.entries(rep.shots)) {
    const c = s.checks;
    md += `| ${name} | ${cols.map((k) => (c[k] ? (c[k].pass ? 'ok' : `**FAIL** ${c[k].detail || ''}`) : '–')).join(' | ')} | ${c.budget_desktop?.gpuMs ?? '–'} | ${c.budget_phone?.gpuMs ?? '–'} |\n`;
  }
  if (rep.consoleErrors.length) md += `\nConsole errors:\n\n${rep.consoleErrors.map((e) => `- ${e}`).join('\n')}\n`;
  if (rep.testsPass !== null) md += `\nInvariant tests: ${rep.testsPass ? 'PASS' : 'FAIL'}\n`;
  return md;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = process.argv[2];
  let tests = null;
  const ti = process.argv.indexOf('--tests');
  if (ti > 0) tests = JSON.parse(fs.readFileSync(process.argv[ti + 1], 'utf8'));
  const rep = evaluate(dir, { tests });
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(rep, null, 1));
  fs.writeFileSync(path.join(dir, 'report.md'), toMarkdown(rep));
  console.log(toMarkdown(rep));
  process.exit(rep.pass ? 0 : 2);
}
