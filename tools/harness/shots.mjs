// Golden-shot renderer. Launches headless Chromium (SwiftShader WebGL2), drives window.__N, writes
// PNG stills + stats.json (timing, renderer counters, pop audit, UI rects, calibration).
//
//   node tools/harness/shots.mjs --iter 003 [--set golden|selftest|signature|all] [--shots a,b]
//                                [--no-timing] [--no-pop] [--video] [--out shots/003]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startServer } from '../serve.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GATES = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/harness/gates.json'), 'utf8'));

export const SETS = {
  selftest: ['st-gradient-raw', 'st-gradient-dither', 'st-haze', 'st-void-clean', 'st-pop-hard', 'st-pop-fade', 'st-heavy', 'st-light', 'st-ui-big', 'st-ui-small', 'st-dead', 'st-blown'],
  golden: ['web-wide', 'web-filament', 'group', 'galaxy', 'disk', 'nebula', 'system', 'planet-orbit', 'entry', 'landscape', 'street', 'drive'],
  signature: ['signature'],
};
SETS.all = [...SETS.golden, ...SETS.signature];
SETS.lookdev = (await import('../../src/shots/lookdev.js')).LOOKDEV_SET;

function args() {
  const a = process.argv.slice(2);
  const o = { iter: null, set: 'all', shots: null, timing: true, pop: true, video: false, out: null, w: 1280, h: 720, quiet: false };
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k === '--iter') o.iter = a[++i];
    else if (k === '--set') o.set = a[++i];
    else if (k === '--shots') o.shots = a[++i].split(',');
    else if (k === '--no-timing') o.timing = false;
    else if (k === '--no-pop') o.pop = false;
    else if (k === '--video') o.video = true;
    else if (k === '--out') o.out = a[++i];
    else if (k === '--quiet') o.quiet = true;
  }
  if (!o.iter) o.iter = 'scratch';
  if (!o.out) o.out = path.join(ROOT, 'shots', o.iter);
  return o;
}

export async function launch({ w = 1280, h = 720 } = {}) {
  const { chromium } = require('playwright');
  const srv = await startServer(0);
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--ignore-gpu-blocklist', '--disable-gpu-vsync'],
  });
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(`${srv.url}index.html?harness=1&w=${w}&h=${h}`);
  await page.waitForFunction(() => window.__N !== undefined, null, { timeout: 60000 });
  const close = async () => { await browser.close(); srv.server.close(); };
  return { page, browser, context, srv, logs, close };
}

function savePNG(dataURL, file) {
  fs.writeFileSync(file, Buffer.from(dataURL.split(',')[1], 'base64'));
}

export async function renderShots(opts) {
  const o = { ...args(), ...opts };
  const names = o.shots || SETS[o.set];
  fs.mkdirSync(o.out, { recursive: true });
  const log = (...m) => { if (!o.quiet) console.log(...m); };
  const H = await launch({ w: o.w, h: o.h });
  const { page } = H;
  const stats = { iter: o.iter, date: new Date().toISOString(), resolution: [o.w, o.h], calibration: {}, shots: {} };

  // Calibrate the software rasterizer at each timing resolution.
  for (const [tier, t] of Object.entries(GATES.tiers)) {
    stats.calibration[tier] = await page.evaluate(([w, h]) => window.__N.calibrate(w, h), t.resolution);
  }
  stats.caps = await page.evaluate(() => window.__N.caps());
  log('calibration', JSON.stringify(stats.calibration));

  for (const name of names) {
    const t0 = Date.now();
    const meta = await page.evaluate((n) => window.__N.load(n), name);
    const rec = { meta, stills: [], timing: {}, pop: null, ui: null, errors: [] };
    // Stills (hero frames for the critic + image metrics).
    await page.evaluate(([w, h]) => window.__N.resize(w, h), [o.w, o.h]);
    const stills = meta.stills || [];
    for (let i = 0; i < stills.length; i++) {
      const r = await page.evaluate((t) => window.__N.renderAt(t), stills[i]);
      const file = stills.length === 1 ? `${name}.png` : `${name}-${String(i + 1).padStart(2, '0')}.png`;
      await page.screenshot({ path: path.join(o.out, file), clip: { x: 0, y: 0, width: o.w, height: o.h } });
      rec.stills.push({ t: stills[i], file, ...r });
    }
    rec.ui = await page.evaluate(() => window.__N.uiRects());

    // Pop audit at reduced resolution (LOD frozen vs live, bisected to single frames).
    if (o.pop && meta.pop) {
      const [pw, ph] = GATES.pop.resolution;
      await page.evaluate(([w, h]) => window.__N.resize(w, h), [pw, ph]);
      const windows = Array.isArray(meta.pop) ? meta.pop : [meta.pop];
      rec.pop = { windows: [], pops: [], renders: 0, worstPerFrame: 0 };
      for (const win of windows) {
        const res = await page.evaluate((a) => window.__N.popAudit(a), {
          t0: win.t0, t1: win.t1, step: win.step || GATES.pop.step, fps: GATES.pop.fps, tau: GATES.pop.tau, freeze: 'lod',
        });
        for (const [k, p] of res.pops.entries()) {
          if (p.frozenPNG) { savePNG(p.frozenPNG, path.join(o.out, `${name}-pop${k}-frozen.png`)); delete p.frozenPNG; }
          if (p.livePNG) { savePNG(p.livePNG, path.join(o.out, `${name}-pop${k}-live.png`)); delete p.livePNG; }
        }
        rec.pop.windows.push({ ...win, renders: res.renders, pops: res.pops.length, worstPerFrame: res.worstPerFrame, truncated: res.truncated });
        rec.pop.pops.push(...res.pops);
        rec.pop.renders += res.renders;
        rec.pop.worstPerFrame = Math.max(rec.pop.worstPerFrame, res.worstPerFrame);
      }
      await page.evaluate(([w, h]) => window.__N.resize(w, h), [o.w, o.h]);
    }

    // Timing per tier at its target resolution.
    if (o.timing && meta.timing && meta.timing.length) {
      for (const [tier, t] of Object.entries(GATES.tiers)) {
        await page.evaluate(([w, h]) => window.__N.resize(w, h), t.resolution);
        const runs = [];
        for (const tt of meta.timing) runs.push(await page.evaluate((x) => window.__N.timeAt(x, 3), tt));
        const cal = stats.calibration[tier];
        const model = (r) => Math.max(0, r.swMs - r.jsMs) * (cal.gflops / t.deviceGflops);
        rec.timing[tier] = {
          resolution: t.resolution,
          runs: runs.map((r) => ({ t: r.t, jsMs: +r.jsMs.toFixed(2), swMs: +r.swMs.toFixed(1), modelGpuMs: +model(r).toFixed(2), calls: r.calls, triangles: r.triangles, points: r.points })),
          maxModelGpuMs: +Math.max(...runs.map(model)).toFixed(2),
          maxJsMs: +Math.max(...runs.map((r) => r.jsMs)).toFixed(2),
          maxCalls: Math.max(...runs.map((r) => r.calls)),
          maxTriangles: Math.max(...runs.map((r) => r.triangles)),
          maxPoints: Math.max(...runs.map((r) => r.points)),
        };
      }
      await page.evaluate(([w, h]) => window.__N.resize(w, h), [o.w, o.h]);
    }
    rec.seconds = (Date.now() - t0) / 1000;
    stats.shots[name] = rec;
    log(`${name}: ${rec.stills.length} stills, pop=${rec.pop ? rec.pop.pops.length : '-'}/${rec.pop ? rec.pop.renders : 0}r, ` +
      Object.entries(rec.timing).map(([k, v]) => `${k} gpu≈${v.maxModelGpuMs}ms js=${v.maxJsMs}ms calls=${v.maxCalls}`).join(' | ') + ` (${rec.seconds.toFixed(1)}s)`);
  }

  if (o.video) {
    stats.video = await renderVideo(page, o, log);
  }
  stats.consoleErrors = H.logs.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'));
  stats.consoleWarnings = H.logs.filter((l) => l.startsWith('[warning]')).slice(0, 50);
  fs.writeFileSync(path.join(o.out, 'stats.json'), JSON.stringify(stats, null, 1));
  await H.close();
  return stats;
}

async function renderVideo(page, o, log) {
  const { spawn } = await import('node:child_process');
  const meta = await page.evaluate(() => window.__N.load('signature'));
  const [vw, vh] = [960, 540];
  await page.evaluate(([w, h]) => window.__N.resize(w, h), [vw, vh]);
  await page.setViewportSize({ width: vw, height: vh });
  const fps = 30;
  const file = path.join(o.out, 'signature.mp4');
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', file]);
  const n = Math.round(meta.duration * fps);
  for (let i = 0; i <= n; i++) {
    await page.evaluate((t) => window.__N.renderAt(t), i / fps);
    const buf = await page.screenshot({ clip: { x: 0, y: 0, width: vw, height: vh } });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 150 === 0) log(`video ${i}/${n}`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  await page.setViewportSize({ width: o.w, height: o.h });
  return { file: path.relative(ROOT, file), frames: n + 1, fps };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  renderShots({}).catch((e) => { console.error(e); process.exit(1); });
}
