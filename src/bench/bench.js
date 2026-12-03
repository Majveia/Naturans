// Real-device benchmark (index.html?bench=1). Answers DECISIONS.md D-002: the harness models GPU time
// from SwiftShader runs and assumed device throughput; this page measures the real thing on the
// owner's desktop and phone, so the budgets can be recalibrated with evidence.
//
// It measures (1) fragment ALU throughput and fill rate with the same microbenchmark the harness uses
// for SwiftShader, and (2) the real frame time of the signature take at its timing points, at the
// device's native resolution (capped at the budget tier's pixel count). Results are shown as JSON to
// paste into DECISIONS.md. Nothing leaves the device.
import { calibrate } from '../harness/calibrate.js';

const TIERS = { desktop: [1920, 1080], phone: [1560, 720] };

function el(tag, css, text) {
  const e = document.createElement(tag);
  if (css) e.style.cssText = css;
  if (text) e.textContent = text;
  return e;
}

function gpuName(gl) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

export async function runBench(app) {
  const ui = app.uiRoot;
  const panel = el('div', 'position:fixed;left:12px;top:12px;max-width:min(560px,92vw);pointer-events:auto;' +
    'font:500 12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#dfe3ea;background:rgba(0,0,0,0.72);' +
    'border:1px solid rgba(255,255,255,0.12);padding:10px 12px;border-radius:6px;');
  panel.dataset.ui = 'bench';
  const status = el('div', '', 'Naturans bench: starting…');
  const pre = el('pre', 'white-space:pre-wrap;word-break:break-word;margin:8px 0 0;max-height:60vh;overflow:auto;');
  panel.append(status, pre);
  ui.appendChild(panel);
  const say = (m) => { status.textContent = m; };

  const engine = app.engine;
  const gl = engine.gl;
  const touch = matchMedia('(pointer: coarse)').matches;
  const tier = app.params.get('tier') || (touch ? 'phone' : 'desktop');
  const [tw, th] = TIERS[tier] || TIERS.desktop;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Native drawing-buffer size, scaled down to at most the tier's pixel count.
  const nw = innerWidth * dpr, nh = innerHeight * dpr;
  const scale = Math.min(1, Math.sqrt((tw * th) / (nw * nh)));
  const rs = scale;
  app.resize(innerWidth, innerHeight, dpr, rs);
  const result = {
    bench: 1, date: new Date().toISOString(), tier, ua: navigator.userAgent, gpu: gpuName(gl),
    dpr, viewport: [innerWidth, innerHeight], drawingBuffer: [engine.size.rw, engine.size.rh],
    calibration: null, signature: null,
  };

  say('Calibrating shader throughput…');
  await nextFrame();
  const cw = engine.size.rw, ch = engine.size.rh;
  // Real GPUs are ~100× faster than SwiftShader: use a longer loop so the timing rises above noise.
  const cals = [];
  for (let i = 0; i < 3; i++) { cals.push(calibrate(cw, ch, { K: 4096, reps: 5 })); await nextFrame(); }
  result.calibration = { w: cw, h: ch, gflops: +median(cals.map((c) => c.gflops)).toFixed(1), fillMpix: +median(cals.map((c) => c.fillMpix)).toFixed(1) };
  pre.textContent = JSON.stringify(result, null, 1);

  say('Loading the world…');
  const meta = await app.loadShot('signature');
  const points = meta.timing || [];
  const runs = [];
  const px = new Uint8Array(4);
  for (const [i, t] of points.entries()) {
    say(`Signature frame ${i + 1}/${points.length} (t=${t}s)…`);
    // Warm up: first sight builds terrain chunks and compiles shaders.
    for (let w = 0; w < 3; w++) { engine.update(t); engine.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); await nextFrame(); }
    const ms = [], js = [];
    for (let k = 0; k < 7; k++) {
      const t0 = performance.now();
      engine.update(t + k * 1e-3);
      engine.render();
      const t1 = performance.now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      ms.push(performance.now() - t0); js.push(t1 - t0);
      await nextFrame();
    }
    runs.push({ t, frameMs: +median(ms).toFixed(2), jsMs: +median(js).toFixed(2), calls: engine.lastInfo.calls, triangles: engine.lastInfo.triangles });
    result.signature = { runs, maxFrameMs: +Math.max(...runs.map((r) => r.frameMs)).toFixed(2), maxJsMs: +Math.max(...runs.map((r) => r.jsMs)).toFixed(2) };
    pre.textContent = JSON.stringify(result, null, 1);
  }
  say('Done. Copy the JSON below into DECISIONS.md (D-002).');
  const copy = el('button', 'margin-top:8px;min-width:44px;min-height:44px;padding:0 14px;background:#111;color:#dfe3ea;' +
    'border:1px solid rgba(255,255,255,0.25);border-radius:4px;font:inherit;', 'Copy JSON');
  copy.onclick = () => navigator.clipboard?.writeText(pre.textContent).then(() => { copy.textContent = 'Copied'; });
  panel.appendChild(copy);
  window.__bench = result;
  // Keep showing the take so the device stays warm and the owner sees what was measured.
  let t = 0, last = performance.now();
  const loop = (now) => {
    t = (t + Math.min(0.1, (now - last) / 1000)) % meta.duration; last = now;
    engine.update(t); engine.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return result;
}
