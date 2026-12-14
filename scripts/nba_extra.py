"""Extra NBA.com stat tables through nba_api (https://github.com/swar/nba_api), for personal analysis.

One snapshot per day in data/nbaextra/<YYYY-MM-DD>.json, so the formula search can test each table walk-forward
(a game only sees snapshots taken before it). Polite: one request every 2.5 seconds, a handful of requests a day,
team on/off tables once a week. stats.nba.com has no robots.txt; NBA.com's terms restrict betting-related use and
building databases: the owner chose to use this for personal analysis (2026-12-14).

Tables:
  playerZones  each player's shots and FG% by court zone (hot and cold zones)
  teamOppZones what each team allows by court zone (defense by zone)
  oppByPos     each team's opponent stats against guards, forwards and centers (vs position)
  matchups     who guarded whom: possessions, points, FG% (player vs defender)
  onOff        weekly: each team's net rating with each player on and off the court

  pip install nba_api
  python scripts/nba_extra.py [--season 2026-27]
"""
import json, os, sys, time, datetime

from nba_api.stats.endpoints import (leaguedashplayershotlocations, leaguedashteamshotlocations, leaguedashteamstats,
                                     leagueseasonmatchups, teamplayeronoffsummary)
from nba_api.stats.static import teams as static_teams

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "nbaextra")
SEASON = sys.argv[sys.argv.index("--season") + 1] if "--season" in sys.argv else "2026-27"
PAUSE = 2.5


def frames(ep):
    """Every result table of an endpoint as {name: {headers, rows}} (shot-location tables have two header rows)."""
    out = {}
    raw = ep.get_dict()
    sets = raw.get("resultSets") or raw.get("resultSet") or []
    if isinstance(sets, dict):
        sets = [sets]
    for s in sets:
        h = s.get("headers")
        if h and isinstance(h[0], dict):  # grouped headers: [{columnNames: zones}, {columnNames: stats}]
            zones = h[0].get("columnNames", [])
            stats = h[1].get("columnNames", [])
            h = {"zones": zones, "stats": stats}
        out[s.get("name", "table")] = {"headers": h, "rows": s.get("rowSet", [])}
    return out


def call(label, fn):
    for attempt in range(3):
        try:
            res = frames(fn())
            time.sleep(PAUSE)
            print(f"{label}: ok ({sum(len(t['rows']) for t in res.values())} rows)")
            return res
        except Exception as e:  # network hiccups: wait and retry, then skip this table
            print(f"{label}: try {attempt + 1} failed ({e.__class__.__name__}: {str(e)[:120]})")
            time.sleep(PAUSE * (attempt + 2))
    return None


def main():
    os.makedirs(OUT, exist_ok=True)
    today = datetime.date.today().isoformat()
    if os.path.exists(os.path.join(OUT, f"{today}.json")) and "--force" not in sys.argv:
        print(f"nba_extra: today's snapshot already taken ({today})")
        return
    snap = {"format": 1, "season": SEASON, "taken": datetime.datetime.now(datetime.timezone.utc).isoformat(), "source": "stats.nba.com via nba_api", "tables": {}}
    T = snap["tables"]
    T["playerZones"] = call("player zones", lambda: leaguedashplayershotlocations.LeagueDashPlayerShotLocations(season=SEASON, distance_range="By Zone", timeout=60))
    T["teamOppZones"] = call("team defense by zone", lambda: leaguedashteamshotlocations.LeagueDashTeamShotLocations(season=SEASON, distance_range="By Zone", measure_type_simple="Opponent", timeout=60))
    T["oppByPos"] = {}
    for pos in ("G", "F", "C"):
        T["oppByPos"][pos] = call(f"opponent vs {pos}", lambda pos=pos: leaguedashteamstats.LeagueDashTeamStats(season=SEASON, measure_type_detailed_defense="Opponent", per_mode_detailed="PerGame", player_position_abbreviation_nullable=pos, timeout=60))
    T["matchups"] = call("defensive matchups", lambda: leagueseasonmatchups.LeagueSeasonMatchups(season=SEASON, per_mode_simple="Totals", timeout=90))
    # weekly: on/off for every team (30 requests), Mondays or when the last one is 7+ days old
    prev = sorted(f for f in os.listdir(OUT) if f.endswith(".json"))
    last_onoff = None
    for f in reversed(prev):
        try:
            with open(os.path.join(OUT, f), encoding="utf-8") as fh:
                if json.load(fh)["tables"].get("onOff"):
                    last_onoff = f[:10]
                    break
        except Exception:
            continue
    if "--onoff" in sys.argv or last_onoff is None or (datetime.date.fromisoformat(today) - datetime.date.fromisoformat(last_onoff)).days >= 7:
        T["onOff"] = {}
        for t in static_teams.get_teams():
            T["onOff"][str(t["id"])] = call(f"on/off {t['abbreviation']}", lambda tid=t["id"]: teamplayeronoffsummary.TeamPlayerOnOffSummary(team_id=tid, season=SEASON, timeout=60))
    path = os.path.join(OUT, f"{today}.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(snap, fh, separators=(",", ":"))
    ok = [k for k, v in T.items() if v]
    print(f"saved {path}: {', '.join(ok)}")


if __name__ == "__main__":
    main()
