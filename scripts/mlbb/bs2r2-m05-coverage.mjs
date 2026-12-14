// bs2r2-m05: last date per league in pages + published series (checks m11's MM/LATAM/BR data gap). Writes data/mlbb/bs2r2-m05-coverage.json.
import fs from "node:fs"; import path from "node:path";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MD = path.join(ROOT, "data", "mlbb"); const L = {};
const add = (lg, d, src) => { if (!d) return; const x = (L[lg] ||= { first: d, last: d, n: 0, src: new Set() }); x.n++; if (d < x.first) x.first = d; if (d > x.last) x.last = d; x.src.add(src); };
for (const f of fs.readdirSync(path.join(MD, "pages"))) for (const m of JSON.parse(fs.readFileSync(path.join(MD, "pages", f))).matches || []) if (m.done) add(m.league, m.date?.slice(0, 10), "page");
for (const f of fs.readdirSync("G:/claude-work/oddssmash/pub/mlbb-series")) { const s = JSON.parse(fs.readFileSync("G:/claude-work/oddssmash/pub/mlbb-series/" + f)); add(s.league, s.date?.slice(0, 10), "pub"); }
const out = Object.fromEntries(Object.entries(L).map(([k, v]) => [k, { ...v, src: [...v.src], inWindow0914: v.last >= "2026-09-14" }]).sort((a, b) => a[1].last.localeCompare(b[1].last)));
fs.writeFileSync(path.join(MD, "bs2r2-m05-coverage.json"), JSON.stringify(out, null, 1)); console.log(JSON.stringify(out));
