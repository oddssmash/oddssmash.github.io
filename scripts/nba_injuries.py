"""Official NBA injury report -> data/injuries.json, data/nba-injury-report.json.

The official report (ak-static.cms.nba.com PDFs, a new one every 15 minutes, US Eastern time) is the only valid pre-tip absence
source. CI order: `node scripts/fetch.mjs` (ESPN list, merged with the last stored report) -> `pip install pdfplumber` ->
`python scripts/nba_injuries.py` -> `node scripts/model.mjs`. Parsed with this file's own parser (the research irparse lost
12.4% of rows to wrapped text in the team column). The game-time column has no AM/PM, so games are matched by ET date and team.

Writes:
  data/injuries.json          report status wins for every player it lists (source "nba-injury-report", ESPN status kept in
                              espnStatus); ESPN-only entries keep source "espn". "Available" stays listed with that status.
  data/nba-injury-report.json the latest report's rows with ESPN ids (fetch.mjs re-applies it on the next run).
Pre-tip T-30 absences for the back-test and props: scripts/props-t30.mjs freezes the report entries of injuries.json at the
last run before tip-off into data/nba-t30-absences.json (one shared file). The pick void rule (t70-nba-publish.mjs) reads
injuries.json directly. Modes: (none) newest report from the web | --pdf FILE [--at ISO] offline test on a local PDF.
Any failure (network, no report yet, no pdfplumber, parse error) leaves the files unchanged and exits 0: never breaks the refresh.
"""
import io
import json
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
INJ_FILE = os.path.join(DATA, "injuries.json")
BASE = "https://ak-static.cms.nba.com/referee/injury/Injury-Report_"
UA = "Mozilla/5.0 (compatible; sports-data-refresh/1.0; injury-report reader)"
MAX_HOURS = 36
STATUSES = ("Out", "Doubtful", "Questionable", "Probable", "Available")


def log(*a):
    print("[nba_injuries]", *a, flush=True)


# ---------- US Eastern time ----------
try:
    from zoneinfo import ZoneInfo
    ET = ZoneInfo("America/New_York")
except Exception:  # no tz database: US rules since 2007 (2nd Sunday of March to 1st Sunday of November, 2 am)
    ET = None


def _nth_sunday(year, month, n):
    d = datetime(year, month, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def to_et(utc_dt):
    if ET is not None:
        return utc_dt.astimezone(ET).replace(tzinfo=None)
    naive = utc_dt.astimezone(timezone.utc).replace(tzinfo=None)
    y = naive.year
    dst_start = _nth_sunday(y, 3, 2) + timedelta(hours=7)  # 2 am EST = 07:00 UTC
    dst_end = _nth_sunday(y, 11, 1) + timedelta(hours=6)   # 2 am EDT = 06:00 UTC
    return naive + timedelta(hours=-4 if dst_start <= naive < dst_end else -5)


def et_to_utc(et_naive):
    if ET is not None:
        return et_naive.replace(tzinfo=ET).astimezone(timezone.utc)
    for off in (4, 5):  # pick the offset that maps back to the same ET wall time
        u = (et_naive + timedelta(hours=off)).replace(tzinfo=timezone.utc)
        if to_et(u) == et_naive:
            return u
    return (et_naive + timedelta(hours=5)).replace(tzinfo=timezone.utc)


# ---------- finding the newest report ----------
def report_urls(et):
    h12 = et.hour % 12 or 12
    ap = "AM" if et.hour < 12 else "PM"
    day = et.strftime("%Y-%m-%d")
    urls = [f"{BASE}{day}_{h12:02d}_{et.minute:02d}{ap}.pdf"]
    if et.minute == 0:
        urls.append(f"{BASE}{day}_{h12:02d}{ap}.pdf")  # older hourly naming
    return urls


def exists(url):
    for method in ("HEAD", "GET"):
        req = urllib.request.Request(url, method=method, headers={"User-Agent": UA, **({"Range": "bytes=0-0"} if method == "GET" else {})})
        try:
            with urllib.request.urlopen(req, timeout=8) as r:
                return 200 <= r.status < 300
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return False
            if method == "GET":
                return False
        except Exception:
            if method == "GET":
                return False
    return False


def find_latest(now_utc=None):
    now_et = to_et(now_utc or datetime.now(timezone.utc))
    t = now_et.replace(minute=now_et.minute - now_et.minute % 15, second=0, microsecond=0)
    for _ in range(MAX_HOURS * 4 + 1):
        for u in report_urls(t):
            if exists(u):
                return u, t
        t -= timedelta(minutes=15)
        time.sleep(0.15)
    return None, None


def download(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


# ---------- parsing (adapted from irparse.py) ----------
HDR_WORDS = ("Game", "Matchup", "Team", "Player", "Current", "Reason")


def parse_injury_pdf(fileobj, not_submitted=None):
    import pdfplumber
    out, edges, cur = [], None, {}
    with pdfplumber.open(fileobj) as pdf:
        for page in pdf.pages:
            ws = page.extract_words(x_tolerance=1.5, y_tolerance=2)
            hdr = [w for w in ws if w["text"] in HDR_WORDS]
            if any(w["text"] == "Reason" for w in hdr) and any(w["text"] == "Player" for w in hdr):
                htop = min(w["top"] for w in hdr if w["text"] in ("Player", "Reason", "Current"))
                games = sorted(w["x0"] for w in hdr if w["text"] == "Game" and abs(w["top"] - htop) < 6)
                X = {"date": games[0], "time": games[1] if len(games) > 1 else games[0] + 90} if games else {}
                for w in hdr:
                    if w["text"] != "Game" and abs(w["top"] - htop) < 6:
                        X[w["text"].lower()] = w["x0"]
                if not {"date", "team", "player", "current"} <= X.keys():
                    if edges is None:
                        continue
                else:
                    edges = sorted(X.items(), key=lambda kv: kv[1])
            elif edges is None:
                continue
            else:  # continuation page without a column header
                htop = min((w["top"] for w in ws if w["text"] in ("Injury", "Report:")), default=-10) + 8
            footer = [w["top"] for w in ws if re.match(r"Page\s*\d", w["text"]) or w["text"] == "Page"]
            lines = {}
            for w in ws:
                if w["top"] <= htop + 3 or any(abs(w["top"] - f) < 4 for f in footer):
                    continue  # header block and the "Page N of M" footer line
                col = None
                for name, x in edges:
                    if w["x0"] >= x - 4:
                        col = name
                if col:
                    lines.setdefault(round(w["top"]), {}).setdefault(col, []).append(w["text"])
            # merge lines whose tops differ by a pixel (one visual row split by rounding)
            merged = {}
            for top in sorted(lines):
                key = next((k for k in merged if abs(k - top) <= 1), None)
                if key is None:
                    merged[top] = {k: list(v) for k, v in lines[top].items()}
                else:
                    for k, v in lines[top].items():
                        merged[key].setdefault(k, []).extend(v)
            rows, extra = [], []
            for top in sorted(merged):
                L = {k: " ".join(v) for k, v in merged[top].items()}
                if "date" in L and not re.match(r"\d{2}/\d{2}/\d{4}", L["date"]):
                    L.pop("date")
                for k in ("date", "time", "matchup", "team"):
                    if k in L:
                        cur[k] = L[k]
                if "date" in L or "matchup" in L:  # new game: the team column restarts
                    if "team" not in L:
                        cur.pop("team", None)
                status = L.get("current", "")
                if "player" in L and status in STATUSES:
                    rows.append({"top": top, **{k: cur.get(k) for k in ("date", "time", "matchup", "team")},
                                 "player": L["player"], "status": status, "reason": L.get("reason", "")})
                elif "NOTYETSUBMITTED" in re.sub(r"\s+", "", " ".join(L.values())).upper() and not_submitted is not None and cur.get("team"):
                    not_submitted.append({"team": cur.get("team"), "matchup": cur.get("matchup")})
                elif "reason" in L and set(L) <= {"reason"}:
                    extra.append((top, L["reason"]))
            for top, txt in extra:  # wrapped reason text belongs to the nearest player row
                if not rows:
                    break
                r = min(rows, key=lambda r: abs(r["top"] - top))
                r["reason"] = (txt + " " + r["reason"] if top < r["top"] else r["reason"] + " " + txt).strip()
            for r in rows:
                r.pop("top", None)
            out += rows
    return out


# ---------- name matching ----------
SUFFIX = {"jr", "sr", "ii", "iii", "iv", "v"}


def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s.replace("'", "").replace(".", ""))
    return " ".join(t for t in s.split() if t not in SUFFIX)


def flip(name):
    """'Jackson Jr., Jaren' -> 'Jaren Jackson Jr.'"""
    if "," in name:
        last, first = name.split(",", 1)
        return f"{first.strip()} {last.strip()}".strip()
    return name.strip()


def load_json(p, default):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


REPORT_FILE = os.path.join(DATA, "nba-injury-report.json")


def report_time_from_name(name):
    """'Injury-Report_2026-12-01_06_30PM' -> UTC datetime of that ET report slot."""
    m = re.search(r"(\d{4}-\d{2}-\d{2})_(\d{2})(?:_(\d{2}))?(AM|PM)", name)
    if not m:
        return None
    h = int(m.group(2)) % 12 + (12 if m.group(4) == "PM" else 0)
    et = datetime.strptime(m.group(1), "%Y-%m-%d").replace(hour=h, minute=int(m.group(3) or 0))
    return et_to_utc(et)


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    s = str(s or "").replace("Z", "")
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"):
        try:
            return datetime.strptime(s[:19] if fmt.endswith("%S") else s[:16], fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return None


def et_day(utc_dt):
    return to_et(utc_dt).strftime("%m/%d/%Y")


class Matcher:
    """Report names -> ESPN ids. Team names from data/teams.json; players from rosters, the ESPN injury list and box scores."""

    def __init__(self, teams, rosters, inj_list=(), boxes=()):
        self.team_by = {}
        for t in teams:
            self.team_by[norm(t.get("name"))] = str(t["id"])
            self.team_by.setdefault(norm(t.get("short")), str(t["id"]))
        self.team_by.setdefault("los angeles clippers", self.team_by.get("la clippers"))
        self.by_team, self.global_names = {}, {}
        def add(tid, pid, name):
            if not tid or not pid or not name:
                return
            n = norm(name)
            if n not in self.by_team.setdefault(str(tid), {}):
                self.by_team[str(tid)][n] = (str(pid), name)
                g = self.global_names.setdefault(n, [])
                if all(x[0] != str(pid) for x in g):
                    g.append((str(pid), name, str(tid)))
        for tid, t in rosters.items():
            for p in t.get("players", []):
                add(tid, p.get("id"), p.get("n"))
        for e in inj_list:
            add(e.get("team"), e.get("id"), e.get("n"))
        for b in boxes:
            for p in b.get("players") or []:
                add(p.get("t"), p.get("id"), p.get("n"))

    def team_id(self, name):
        n = norm(name or "")
        if not n:
            return None
        if n in self.team_by:
            return self.team_by[n]
        for k, v in self.team_by.items():
            if k and (n.endswith(" " + k) or k.endswith(" " + n)):
                return v
        return None

    def player_id(self, tid, raw):
        n = norm(flip(raw))
        if tid and n in self.by_team.get(tid, {}):
            return self.by_team[tid][n]
        g = self.global_names.get(n, [])
        if len(g) == 1:
            return g[0][0], g[0][1]
        if tid and "," in raw:  # unique last name + first initial on the team
            last = norm(raw.split(",", 1)[0])
            first = norm(raw.split(",", 1)[1])[:1]
            c = [v for k, v in self.by_team.get(tid, {}).items() if k.endswith(" " + last) and k[:1] == first]
            if len(c) == 1:
                return c[0]
        return None


def resolve_rows(rows, M):
    """Adds tid / id / n to every parsed row (id None when the name is not matched)."""
    out = []
    for r in rows:
        tid = M.team_id(r.get("team"))
        m = M.player_id(tid, r["player"]) if r.get("player") else None
        out.append({**r, "tid": tid, "id": m[0] if m else None, "n": m[1] if m else flip(r.get("player") or "")})
    return out


def save_json(path, obj, indent=None):
    fd, tmp = tempfile.mkstemp(dir=DATA, prefix=".nbainj.", suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=indent, separators=None if indent else (",", ":"))
    os.replace(tmp, path)


def merge_into_injuries(inj, rows, report_iso, M):
    """Official report over ESPN: the report status wins for every player it lists; ESPN fills the rest."""
    lst = inj["list"]
    for e in lst:
        e.setdefault("source", "espn")
    idx = {str(e.get("id")): e for e in lst if e.get("id")}
    seen, matched, unmatched = set(), 0, []
    for r in rows:  # rows are in game order: the first listing of a player is his next game
        pid = r.get("id")
        if not pid:
            unmatched.append(f"{flip(r['player'])} ({r.get('team') or '?'})")
            continue
        if pid in seen:
            continue
        seen.add(pid)
        matched += 1
        tid = r.get("tid")
        game = {"date": r.get("date"), "time": r.get("time"), "matchup": r.get("matchup")}
        reason = re.sub(r"\s+", " ", r.get("reason") or "").strip()
        e = idx.get(pid)
        if e is not None and e.get("source") != "nba-injury-report":  # ESPN entry: the report status wins
            e["espnStatus"] = e.get("status")
            e.update(status=r["status"], source="nba-injury-report", reportTime=report_iso, reason=reason, reportGame=game)
            if not e.get("detail") and reason:
                e["detail"] = reason
            if tid and not e.get("team"):
                e["team"] = tid
        elif e is not None:  # already from a report (this or an earlier run)
            e.update(status=r["status"], reportTime=report_iso, reason=reason, reportGame=game, team=tid or e.get("team"))
            if not e.get("detail") or "espnStatus" not in e:
                e["detail"] = e.get("detail") or reason
        else:
            e = {"team": tid, "id": pid, "n": r.get("n"), "status": r["status"], "date": report_iso, "detail": reason, "long": "",
                 "type": "", "returnDate": None, "source": "nba-injury-report", "reportTime": report_iso, "reason": reason, "reportGame": game}
            lst.append(e)
            idx[pid] = e
    return matched, unmatched


def run_live(pdf_path=None, at=None):
    inj = load_json(INJ_FILE, None)
    if not inj or not isinstance(inj.get("list"), list):
        log("data/injuries.json missing or unreadable: left unchanged (run node scripts/fetch.mjs first)")
        return
    if pdf_path:  # offline test: a local PDF read as the report of time `at`
        report_utc = parse_iso(at) or report_time_from_name(os.path.basename(pdf_path)) or datetime.now(timezone.utc)
        url, blob = "file:" + os.path.basename(pdf_path), open(pdf_path, "rb").read()
    else:
        url, et = find_latest()
        if not url:
            log(f"no official report found in the last {MAX_HOURS} hours: injuries.json unchanged")
            return
        report_utc = et_to_utc(et)
        prev = load_json(REPORT_FILE, {})
        if prev.get("url") == url and prev.get("rows"):
            log("newest report", url, "already read: re-applying the stored rows")
            blob = None
        else:
            blob = download(url)
    report_iso = iso(report_utc)
    log("report", url, "->", report_iso)
    M = Matcher(load_json(os.path.join(DATA, "teams.json"), []), load_json(os.path.join(DATA, "rosters.json"), {}), inj["list"])
    not_submitted = []
    if blob is None:
        rows = [{k: v for k, v in r.items()} for r in load_json(REPORT_FILE, {}).get("rows", [])]
        not_submitted = [{"team": x, "matchup": ""} for x in load_json(REPORT_FILE, {}).get("notSubmitted", [])]
    else:
        try:
            rows = resolve_rows(parse_injury_pdf(io.BytesIO(blob), not_submitted), M)
        except ImportError:
            log("pdfplumber is not installed (pip install pdfplumber): injuries.json unchanged")
            return
    if not rows:
        log("report parsed to 0 rows (PDF not ready yet?): injuries.json unchanged")
        return

    matched, unmatched = merge_into_injuries(inj, rows, report_iso, M)
    ns = [f"{x['team']} ({x['matchup']})" if x.get("matchup") else x["team"] for x in not_submitted]
    inj["officialReport"] = {"url": url, "time": report_iso, "fetched": iso(datetime.now(timezone.utc)),
                             "rows": len(rows), "matched": matched, "unmatched": unmatched, "notSubmitted": ns}
    save_json(INJ_FILE, inj, indent=2)
    # the latest report itself (rows with ESPN ids): scripts/fetch.mjs re-applies it over ESPN's list on the next run
    save_json(REPORT_FILE, {"url": url, "time": report_iso, "fetched": inj["officialReport"]["fetched"],
                            "rows": [{k: r.get(k) for k in ("date", "time", "matchup", "team", "tid", "player", "id", "n", "status", "reason")} for r in rows],
                            "notSubmitted": ns, "note": "Latest official NBA injury report (ak-static.cms.nba.com), parsed by scripts/nba_injuries.py. Game time is printed without AM/PM: games are matched by ET date and team."})
    counts = {}
    for r in rows:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    log(f"rows {len(rows)} {counts}; matched {matched}; unmatched {len(unmatched)}; list now {len(inj['list'])}")
    if unmatched:
        log("unmatched:", "; ".join(unmatched[:20]))


def main(argv):
    if "--pdf" in argv:
        run_live(argv[argv.index("--pdf") + 1], argv[argv.index("--at") + 1] if "--at" in argv else None)
    else:
        run_live()


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as ex:  # never break the refresh
        log("failed, injuries.json unchanged:", type(ex).__name__, ex)
    sys.exit(0)
