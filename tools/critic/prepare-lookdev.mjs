// Prepare the blind look-dev cut: copy each art direction's two stills under a neutral random label,
// write the prompt, and keep the label → art-direction mapping in tools/critic/rounds/lookdev-<tag>.json.
//   node tools/critic/prepare-lookdev.mjs --src shots/<iter> --dir <scratch>/lookdev --tag <iter>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { LOOKDEV_SET } from '../../src/shots/lookdev.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const a = process.argv.slice(2);
const opt = (k, d = null) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const src = path.resolve(ROOT, opt('--src'));
const dir = path.resolve(opt('--dir'));
const tag = opt('--tag', 'x');
const order = [...LOOKDEV_SET];
for (let i = order.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const mapping = {}, listing = [];
order.forEach((shot, i) => {
  const label = `V${String(i + 1).padStart(2, '0')}`;
  mapping[label] = shot.replace(/^lookdev-/, '');
  for (const [suf, view] of [['-01', 'orbit'], ['-02', 'coast']]) {
    const f = path.join(src, `${shot}${suf}.png`);
    if (!fs.existsSync(f)) throw new Error(`missing ${f}`);
    const out = path.join(dir, `${label}-${view}.png`);
    fs.copyFileSync(f, out);
    listing.push(out);
  }
});
listing.sort();
const prompt = fs.readFileSync(path.join(ROOT, 'tools/critic/LOOKDEV.md'), 'utf8')
  .replaceAll('{{N}}', String(order.length)).replace('{{IMAGES}}', listing.map((f) => `- ${f}`).join('\n'));
fs.writeFileSync(path.join(dir, 'PROMPT.txt'), prompt);
fs.mkdirSync(path.join(ROOT, 'tools/critic/rounds'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'tools/critic/rounds', `lookdev-${tag}.json`), JSON.stringify({ tag, src: path.relative(ROOT, src), date: new Date().toISOString(), mapping }, null, 1));
console.log(path.join(dir, 'PROMPT.txt'));
