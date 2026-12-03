// Record a critic verdict for a round and de-blind it.
//   node tools/critic/record.mjs --round 4 --verdict <file with the critic's JSON (fenced or raw)>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const a = process.argv.slice(2);
const opt = (k) => a[a.indexOf(k) + 1];
const round = opt('--round');
const raw = fs.readFileSync(opt('--verdict'), 'utf8');
const m = raw.match(/```json\s*([\s\S]*?)```/);
const verdict = JSON.parse(m ? m[1] : raw);
const file = path.join(ROOT, 'tools/critic/rounds', `r${round}.json`);
const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
const labelOf = (dir) => (rec.A === dir ? 'A' : rec.B === dir ? 'B' : null);
const newLabel = labelOf(rec.new);
const oldLabel = rec.old ? labelOf(rec.old) : null;
let winner = 'none';
if (verdict.preference === newLabel) winner = 'new';
else if (oldLabel && verdict.preference === oldLabel) winner = 'old';
const score = (l) => (l && verdict.sets[l] ? verdict.sets[l].overall : null);
rec.verdict = verdict;
rec.outcome = { winner, newScore: score(newLabel), oldScore: score(oldLabel), confidence: verdict.confidence };
fs.writeFileSync(file, JSON.stringify(rec, null, 1));
console.log(JSON.stringify(rec.outcome));
