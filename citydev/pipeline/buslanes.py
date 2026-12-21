"""Reserved (bus) lanes from the City's by-laws, by direction and hour (SPEC §12.5 stage 2).

Municipal Code ch. 950, Schedule 22 "Reserved Lanes for Designated Classes of Vehicles" (the same by-law file as
curbs.py) lists each reserved lane: street, between two points, which lanes ("Westerly Northbound and Easterly
Southbound", "Northerly Eastbound"), for whom and when. Kept: lanes for public transit vehicles (PTVs, the TTC, GO,
with taxis and bicycles allowed or not). Left out: HOV lanes (carpools use them: the player's call), left-turn lanes,
and lanes that applied only on past dates (the 2015 Games). Each entry is matched to the street graph as curbs.py
matches parking (its street by name, its "between" by the junctions or metres named), and each lane to the edges
whose direction of travel runs the compass way it names.

A streetcar's own right-of-way (Spadina, St Clair, Queens Quay: track in a median off the carriageway's centre line)
is a reserved lane too, but cars never had it: it frees the streetcars there and takes nothing from cars. Elsewhere a
reserved lane takes a traffic lane from cars in its hours, and buses run free in it. Which lane the by-law says by
its side: driving on the right, "Easterly Northbound" is the curb lane, "Westerly Northbound" the inner one (King
Street's and Bathurst's: the streetcar lanes). Streetcars gain from an inner lane, not from a curb one.

Output, one value per edge in streets.json: busHrs = forward + 16 * backward (along a->b), each a mask of when the
lane is in force: 1 weekday morning rush (6-10), 2 weekday midday (10-15), 4 weekday evening rush (15-19), 8 also
evenings and weekends; bit 256 when the edge is a streetcar right-of-way, 512 when the forward lane is an inner one,
1024 the backward one. busF/busB stay OSM's (bus lanes among the
traffic lanes): its bus lanes not in the by-law are taken as in force at all hours, and a lane found only in the
by-law is the curb lane (js/map/section.js draws it).
"""

import json
import math
import re
from collections import defaultdict

from curbs import Graph, covered, norm, stretch

SCHEDULE = "950-22"
COMPASS = {"north": (0, 1), "south": (0, -1), "east": (1, 0), "west": (-1, 0)}
ANYTIME = 15
ROW = 256
COVER = 0.5
TRACK_NEAR_M = 12  # a tram track this near an edge runs along it…
ROW_M = 4.5  # …in its own right-of-way when further than this from the edge's centre line (as streettrack.py)
PERIODS = [(1, 360, 600), (2, 600, 900), (4, 900, 1140)]


def extract(raw_path):
    """The reserved-lane entries in force: [{street, between, lanes, who, times}] (read a record at a time)."""
    text = open(raw_path, encoding="utf-8").read()
    i = text.index("[", text.index('"value"')) + 1
    dec = json.JSONDecoder()
    out = []
    p = "templateID_950_22_"
    while True:
        while text[i] in " \r\n\t,":
            i += 1
        if text[i] == "]":
            break
        rec, i = dec.raw_decode(text, i)
        if rec.get("templateId") != SCHEDULE or rec.get("latestRegulationActionByStatus") == "Repealed":
            continue
        d = rec.get("byLawDetailFields") or {}
        out.append({"street": d.get(p + "Highway") or "", "between": d.get(p + "Between") or "",
                    "lanes": d.get(p + "Lanes") or "", "who": d.get(p + "Designated_Class_of_Vehicle") or "",
                    "times": d.get(p + "Time_and_or_Days") or ""})
    return out


TIME = r"(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)|(noon)|(midnight)"


def minutes(m):
    if m.group(4):
        return 720
    if m.group(5):
        return 0
    h = int(m.group(1)) % 12 + (12 if m.group(3).startswith("p") else 0)
    return h * 60 + int(m.group(2) or 0)


def hours(times):
    """The mask of when a lane is in force (see the module notes), or 0 if never now."""
    t = times.lower()
    if re.search(r"\b(19|20)\d\d\b", t):
        return 0  # (for set dates in the past)
    if not t.strip() or "anytime" in t:
        return ANYTIME
    spans = []
    hits = list(re.finditer(TIME, t))
    for a, b in zip(hits[::2], hits[1::2]):
        s, e = minutes(a), minutes(b)
        spans += [(s, e)] if e > s else [(s, 1440), (0, e)]
    if not spans:
        return ANYTIME
    mask = 0
    for bit, lo, hi in PERIODS:
        if sum(max(0, min(e, hi) - max(s, lo)) for s, e in spans) >= 60:
            mask |= bit
    weekdays_only = re.search(r"\b(mon|fri)", t) and not re.search(r"\b(sat|sun|daily)", t)
    if not weekdays_only and sum(e - s for s, e in spans) >= 18 * 60:
        mask |= 8
    return mask


def wanted(entry):
    who = (entry["who"] or "").lower()
    lanes = entry["lanes"].lower()
    if "hov" in who or "games client" in who:
        return False
    if re.search(r"left[\s-]*turn", lanes):
        return False
    return True


RIGHT = {"north": "east", "south": "west", "east": "south", "west": "north"}  # the curb side, driving on the right


def ways(lanes):
    """[(compass vector of a direction of travel the entry names, inner lane?)] ([] for both ways, curb lanes)."""
    out = {}
    for side, way in re.findall(r"(?:(north|south|east|west|centre|center)\w*\s+)?(north|south|east|west)bound", lanes.lower()):
        out.setdefault(way, bool(side) and side != RIGHT[way])
    if "adjacent to the curb" in lanes.lower() or "median" in lanes.lower():
        out = {w: True for w in out}
    return [(COMPASS[w], inner) for w, inner in out.items()]


def track_grid(track):
    """Points every 5 m along the street-level tram track, on a 50 m grid: {cell: [(x, y), ...]}."""
    grid = defaultdict(list)
    for t in track:
        pts = t
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            n = max(1, int(math.hypot(x1 - x0, y1 - y0) // 5))
            for s in range(n + 1):
                x, y = x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n
                grid[(int(x // 50), int(y // 50))].append((x, y))
    return grid


def track_offset(grid, pts):
    """Distance from an edge's middle to the nearest tram track (None if none within TRACK_NEAR_M)."""
    total = sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
    half = total / 2
    mx, my = pts[0]
    for p, q in zip(pts, pts[1:]):
        d = math.dist(p, q)
        if d >= half:
            f = half / (d or 1)
            mx, my = p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f
            break
        half -= d
    best = None
    cx, cy = int(mx // 50), int(my // 50)
    for i in (cx - 1, cx, cx + 1):
        for j in (cy - 1, cy, cy + 1):
            for x, y in grid.get((i, j), ()):
                d = math.hypot(x - mx, y - my)
                if d <= TRACK_NEAR_M and (best is None or d < best):
                    best = d
    return best


def build_bus_lanes(streets, entries, track, to_xy):
    """busHrs per edge (see the module notes) and a summary."""
    E = streets["edges"]
    n = len(E["a"])
    fwd = [ANYTIME if E["busF"][k] else 0 for k in range(n)]
    back = [ANYTIME if E["busB"][k] else 0 for k in range(n)]
    row = [False] * n
    inner = [0] * n
    g = Graph(streets, to_xy)
    grid = track_grid([[to_xy(t["c"][i] / 1e5, t["c"][i + 1] / 1e5) for i in range(0, len(t["c"]), 2)]
                       for t in track["tracks"] if not t.get("under")])
    stats = defaultdict(int)
    for entry in entries:
        if not wanted(entry):
            stats["not for transit alone, or a turn lane"] += 1
            continue
        mask = hours(entry["times"])
        if not mask:
            stats["past dates"] += 1
            continue
        street = norm(re.sub(r"\s*\(.*?\)", "", entry["street"]).split("/")[0])
        if street not in g.by_name:
            stats["street not found"] += 1
            continue
        se = stretch(g, street, entry["between"])
        if not se:
            stats["between not matched"] += 1
            continue
        stats["matched"] += 1
        compass = ways(entry["lanes"])
        for k in g.by_name[street]:
            pts = g.lines[k]
            if covered(pts, *se) < COVER:
                continue
            dx, dy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
            dirs = []  # (+1 along a->b, -1 against; inner lane?)
            for (cx, cy), inn in compass or [((dx, dy), False), ((-dx, -dy), False)]:
                dirs.append((1 if dx * cx + dy * cy > 0 else -1, inn))
            if E["oneway"][k]:
                dirs = [d for d in dirs if d[0] == 1]
            if not dirs:
                continue
            off = track_offset(grid, pts)
            if off is not None and off > ROW_M:
                row[k] = True
            for d, inn in set(dirs):
                if d == 1:
                    fwd[k] |= mask
                    inner[k] |= 512 if inn else 0
                else:
                    back[k] |= mask
                    inner[k] |= 1024 if inn else 0
            stats["edges set"] += 1
    km = sum(E["len"][k] for k in range(n) if fwd[k] or back[k]) / 1000
    stats["km of street with a lane"] = round(km, 1)
    stats["right-of-way edges"] = sum(row)
    stats["inner-lane edges"] = sum(1 for x in inner if x)
    bus = [f | (b << 4) | (ROW if r else 0) | i for f, b, r, i in zip(fwd, back, row, inner)]
    return bus, ", ".join(f"{k} {v}" for k, v in stats.items())


def load_entries(cache_dir, raw_path):
    """The schedule's entries, boiled down once to a small cache beside the by-law file."""
    path = cache_dir / "bus-lanes.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    out = extract(raw_path)
    path.write_text(json.dumps(out), encoding="utf-8")
    return out
