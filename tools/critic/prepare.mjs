// Prepare a blind critic round: copy two builds' shots into neutral A/B folders (random assignment),
// write the prompt, and record the hidden mapping in tools/critic/rounds/ (never shown to the critic).
//
//   node tools/critic/prepare.mjs --round 4 --new shots/004 [--old shots/003] --dir <scratch>/critic/r4
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const a = process.argv.slice(2);
const opt = (k, d = null) => (a.includes(k) ? a[a.indexOf(k) + 1] : d);
const round = opt('--round');
const newDir = path.resolve(ROOT, opt('--new'));
const oldDir = opt('--old') ? path.resolve(ROOT, opt('--old')) : null;
const outDir = path.resolve(opt('--dir'));
const only = opt('--only') ? opt('--only').split(',') : null;

const ORDER = ['web-wide', 'web-filament', 'group', 'galaxy', 'disk', 'nebula', 'system', 'planet-orbit', 'entry', 'landscape', 'street', 'drive'];

function collect(dir) {
  const files = [];
  for (const [i, n] of ORDER.entries()) {
    if (only && !only.includes(n)) continue;
    for (const suf of ['', '-01', '-02', '-03']) {
      const f = path.join(dir, `${n}${suf}.png`);
      if (fs.existsSync(f)) files.push({ src: f, name: `${String(i + 1).padStart(2, '0')}-${n}${suf}.png` });
    }
  }
  if (!only || only.includes('signature')) {
    const c = path.join(dir, 'signature-contact.png');
    if (fs.existsSync(c)) files.push({ src: c, name: 'S-signature-contact-sheet.png' });
    // A few full-size frames from the signature take.
    for (const k of ['02', '05', '08', '11', '14', '16']) {
      const f = path.join(dir, `signature-${k}.png`);
      if (fs.existsSync(f)) files.push({ src: f, name: `S-signature-frame-${k}.png` });
    }
  }
  return files;
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const flip = oldDir ? crypto.randomInt(2) === 1 : false;
const sets = oldDir ? (flip ? { A: oldDir, B: newDir } : { A: newDir, B: oldDir }) : { A: newDir };
const listing = [];
for (const [label, dir] of Object.entries(sets)) {
  const d = path.join(outDir, label);
  fs.mkdirSync(d);
  for (const f of collect(dir)) {
    fs.copyFileSync(f.src, path.join(d, f.name));
    listing.push(path.join(d, f.name));
  }
}
const refsDir = path.join(ROOT, 'refs');
let refs = [];
if (fs.existsSync(refsDir)) {
  refs = fs.readdirSync(refsDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  if (refs.length) {
    fs.mkdirSync(path.join(outDir, 'refs'));
    for (const r of refs) { fs.copyFileSync(path.join(refsDir, r), path.join(outDir, 'refs', r)); listing.push(path.join(outDir, 'refs', r)); }
  }
}
const defects = fs.readFileSync(path.join(ROOT, 'tools/critic/DEFECTS.md'), 'utf8');
fs.copyFileSync(path.join(ROOT, 'tools/critic/DEFECTS.md'), path.join(outDir, 'DEFECTS.md'));
let mode = oldDir
  ? 'There are two sets of images, A and B, rendered from the same scripted camera paths by two different builds (in random order). Compare them blind and decide which set is better overall, citing image names and defect IDs. Prefer the set a demanding documentary director would ship. If they are essentially identical, answer "none" and explain.'
  : 'There is one set (A). Score it thoroughly; preference must be "none".';
if (refs.length) mode += ' Reference stills are in the refs folder: they are NOT designs to copy; use them only to name the three biggest quality gaps between the preferred set and the references (refs_gaps).';
const prompt = fs.readFileSync(path.join(ROOT, 'tools/critic/PROMPT.md'), 'utf8')
  .replace('{{MODE_RULES}}', mode)
  .replace('{{DEFECTS}}', `(also at ${path.join(outDir, 'DEFECTS.md')})\n\n` + defects)
  .replace('{{IMAGES}}', listing.map((f) => `- ${f}`).join('\n'));
fs.writeFileSync(path.join(outDir, 'PROMPT.txt'), prompt);
const roundsDir = path.join(ROOT, 'tools/critic/rounds');
fs.mkdirSync(roundsDir, { recursive: true });
fs.writeFileSync(path.join(roundsDir, `r${round}.json`), JSON.stringify({
  round, date: new Date().toISOString(), A: path.relative(ROOT, sets.A), B: sets.B ? path.relative(ROOT, sets.B) : null,
  new: path.relative(ROOT, newDir), old: oldDir ? path.relative(ROOT, oldDir) : null, images: listing.length, refs: refs.length,
}, null, 1));
console.log(path.join(outDir, 'PROMPT.txt'));
