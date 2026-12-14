// bs2-nba-06-fetch.mjs — download a sample of official NBA injury reports (this season) and parse them.
// Slots per game day: 11:00 AM ET (morning), and per distinct tip: T-120, T-60, T-30, T-15, T-0 (floored to 15 min ET),
// plus the freeze time of every graded pick (floored to 15 min). Missing slot -> step back 15 min (max 8 tries).
// PDFs -> G:/claude-work/oddssmash/ir/pdf, parsed rows -> G:/claude-work/oddssmash/ir/parsed/<name>.json
// Run: node scripts/bs2-nba-06-fetch.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const ROOT = 'E:/C-drive-relocated/Codex-projects-2026-11-05/nba-analyzer';
const IR = 'G:/claude-work/oddssmash/ir';
const PY = 'G:/claude-work/oddssmash/venv/Scripts/python.exe';
fs.mkdirSync(`${IR}/pdf`, { recursive: true }); fs.mkdirSync(`${IR}/parsed`, { recursive: true });
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ET offset: EDT (-4) until 2026-11-01 06:00Z, EST (-5) after
const etOff = (ms) => (ms < Date.parse('2026-11-01T06:00Z') ? -4 : -5);
export function slotName(ms) {
  const q = 15 * 60e3; ms = Math.floor(ms / q) * q;
  const d = new Date(ms + etOff(ms) * 3600e3);
  const day = d.toISOString().slice(0, 10); let h = d.getUTCHours(); const m = d.getUTCMinutes();
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return { ms, name: `Injury-Report_${day}_${String(h).padStart(2, '0')}_${String(m).padStart(2, '0')}${ap}` };
}
const morningMs = (tipMs) => { // 11:00 AM ET on the ET game day
  const d = new Date(tipMs + etOff(tipMs) * 3600e3); const day = d.toISOString().slice(0, 10);
  return Date.parse(day + 'T11:00Z') - etOff(tipMs) * 3600e3;
};

if (process.argv[1] && process.argv[1].endsWith('bs2-nba-06-fetch.mjs')) {
  const now = Date.now();
  const games = [];
  for (const f of fs.readdirSync(`${ROOT}/data/games`)) {
    if (!f.endsWith('.json')) continue;
    const b = J(`${ROOT}/data/games/${f}`);
    if (b.season !== 2027 || b.stype === 1 || !b.completed) continue;
    games.push({ id: b.id, tip: Date.parse(b.date) });
  }
  const want = new Map(); // ms -> reason
  const add = (ms, why) => { if (ms < now - 5 * 60e3) { const s = slotName(ms); if (!want.has(s.ms)) want.set(s.ms, why); } };
  for (const g of games) {
    add(morningMs(g.tip), 'morning');
    for (const m of [120, 60, 30, 15, 0]) add(g.tip - m * 60e3, 'T-' + m);
  }
  const PL = J('G:/claude-work/oddssmash/pub/nba-picks-log.json').picks;
  const LED = J(`${ROOT}/data/picks-ledger.json`).picks;
  for (const p of [...PL, ...(Array.isArray(LED) ? LED : Object.values(LED))]) if (p.frozen && p.status && p.status !== 'pending') add(Date.parse(p.frozen), 'freeze');
  const slots = [...want.keys()].sort((a, b) => a - b);
  console.log('games', games.length, 'slots', slots.length);

  const index = fs.existsSync(`${IR}/index.json`) ? J(`${IR}/index.json`) : {};
  async function getSlot(ms) {
    const key = slotName(ms).name;
    if (index[key]) return;
    for (let k = 0; k < 8; k++) {
      const s = slotName(ms - k * 15 * 60e3);
      const file = `${IR}/pdf/${s.name}.pdf`;
      if (fs.existsSync(file) && fs.statSync(file).size > 5000) { index[key] = { got: s.name, ms: s.ms, back: k }; return; }
      try {
        const r = await fetch(`https://ak-static.cms.nba.com/referee/injury/${s.name}.pdf`);
        if (r.ok) { const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 5000 && buf.slice(0, 4).toString() === '%PDF') { fs.writeFileSync(file, buf); index[key] = { got: s.name, ms: s.ms, back: k }; return; } }
      } catch (e) { /* retry earlier slot */ }
    }
    index[key] = { got: null, ms };
  }
  const queue = [...slots];
  await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) await getSlot(queue.shift()); }));
  fs.writeFileSync(`${IR}/index.json`, JSON.stringify(index));
  const pdfs = [...new Set(Object.values(index).map((x) => x.got).filter(Boolean))].filter((n) => !fs.existsSync(`${IR}/parsed/${n}.json`));
  console.log('pdfs to parse', pdfs.length, 'missing slots', Object.values(index).filter((x) => !x.got).length);
  const code = `import sys, json\nsys.path.insert(0, 'G:/claude-work/oddssmash')\nfrom irparse import parse_injury_pdf\nfor n in sys.argv[1:]:\n    try:\n        rows = parse_injury_pdf('${IR}/pdf/' + n + '.pdf')\n    except Exception as e:\n        rows = {'error': str(e)}\n    open('${IR}/parsed/' + n + '.json', 'w').write(json.dumps(rows))\n`;
  for (let i = 0; i < pdfs.length; i += 40) {
    execFileSync(PY, ['-I', '-c', code, ...pdfs.slice(i, i + 40)], { stdio: 'inherit' });
    console.log('parsed', Math.min(i + 40, pdfs.length), '/', pdfs.length);
  }
}
