// Quick look: render a shot at chosen times to PNGs (no gates). For development only.
//   node tools/harness/peek.mjs <shot> <t1,t2,...> [outDir] [w] [h]
import fs from 'node:fs';
import path from 'node:path';
import { launch } from './shots.mjs';

const [shot = 'signature', times = '0', out = 'shots/peek', w = '640', h = '360'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const H = await launch({ w: +w, h: +h });
const t0 = Date.now();
try {
  const meta = await H.page.evaluate((n) => window.__N.load(n), shot);
  console.log('loaded', shot, JSON.stringify(meta), `${Date.now() - t0}ms`);
  for (const t of times.split(',').map(Number)) {
    const s = Date.now();
    const r = await H.page.evaluate((x) => window.__N.renderAt(x), t);
    const file = path.join(out, `${shot}-${String(t).padStart(6, '0')}.png`);
    await H.page.screenshot({ path: file, clip: { x: 0, y: 0, width: +w, height: +h } });
    const probe = await H.page.evaluate(() => ({ planet: window.__app.probe('planet'), sys: window.__app.probe('system') }));
    console.log(`t=${t} js=${r.jsMs.toFixed(1)}ms sw=${r.swMs.toFixed(0)}ms calls=${r.calls} tris=${r.triangles} pts=${r.points} wall=${Date.now() - s}ms`, JSON.stringify(probe.planet));
  }
} finally {
  for (const l of H.logs.slice(0, 30)) console.log(l);
  await H.close();
}
