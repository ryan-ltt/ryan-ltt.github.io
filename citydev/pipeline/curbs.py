"""Street parking by side and hour, from the City's traffic and parking by-laws (SPEC §12.5 stage 2).

Toronto Open Data's "Traffic and Parking By-Law Schedules" (Municipal Code ch. 950; Open Government Licence –
Toronto) list every stretch of street where parking is limited, as text: street, side, "between" two points, times.
In Toronto parking is allowed where no sign says otherwise, so each street starts with parking on both sides
(none on highways and ramps), OSM's parking tags where it has them, then the schedules in force:
  15 Parking for Restricted Periods  -> parking (time-limited parking is still parking)
  13 No Parking, 14 No Stopping, 16 No Standing -> none, or none at rush hour only
Each entry is matched to the street graph by name: its "between" points are junctions with the streets it names,
or points some metres along the street from them, and the edges of that street lying mostly between them take it.

Output, one value per edge in streets.json: curb = right + 4 * left (sides along a->b), each
  0 no parking, 1 parking outside rush hours only (the curb lane carries traffic 7-10 and 3-7 on weekdays),
  2 parking.
"""

import json
import math
import re
import urllib.request
from collections import defaultdict

PACKAGE = "traffic-and-parking-by-law-schedules"
CKAN = "https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id="
SCHEDULES = {"950-13": "no", "950-14": "no", "950-15": "yes", "950-16": "no"}
NO_PARKING_CLASSES = {"motorway", "trunk", "trail"}
COMPASS = {"north": (0, 1), "south": (0, -1), "east": (1, 0), "west": (-1, 0)}
COVER = 0.5  # an entry takes an edge when it covers at least this share of it


def download(path, user_agent):
    """The by-law file (about 1.1 GB), streamed to `path`."""
    with urllib.request.urlopen(urllib.request.Request(CKAN + PACKAGE, headers={"User-Agent": user_agent})) as r:
        url = json.load(r)["result"]["resources"][0]["url"]
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": user_agent})) as r, \
            open(path, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)


def extract(raw_path):
    """The parking entries in force from the by-law file: [{kind, street, between, side, times}]. The file is
    read one record at a time (as a whole it would not fit in memory as objects)."""
    text = open(raw_path, encoding="utf-8").read()
    i = text.index("[", text.index('"value"')) + 1
    dec = json.JSONDecoder()
    out = []
    while True:
        while text[i] in " \r\n\t,":
            i += 1
        if text[i] == "]":
            break
        rec, i = dec.raw_decode(text, i)
        tid = rec.get("templateId")
        if tid not in SCHEDULES or rec.get("latestRegulationActionByStatus") == "Repealed":
            continue
        p = f"templateID_{tid.replace('-', '_')}_"
        d = rec.get("byLawDetailFields") or {}
        out.append({
            "kind": SCHEDULES[tid], "street": d.get(p + "Highway") or "", "between": d.get(p + "Between") or "",
            "side": d.get(p + "Side") or "",
            "times": d.get(p + "Prohibited_Times_and_or_Days") or d.get(p + "Times_and_or_Days") or "",
        })
    return out


def norm(name):
    s = re.sub(r"\(.*?\)", "", name.lower()).replace("’", "'")
    s = re.sub(r"\bst\.?\s", "saint ", s) if re.match(r"\s*st\.?\s+[a-z]", s) else s
    return re.sub(r"\s+", " ", s).strip(" .")


SUFFIX = r"\s+(street|avenue|road|drive|boulevard|crescent|court|place|lane|gardens|circle|parkway|way|trail|square|terrace|grove|gate|park|heights|hill|east|west|north|south)$"


def stem(name):
    s = name
    while True:
        t = re.sub(SUFFIX, "", s)
        if t == s or not t:
            return s
        s = t


# Times: the minutes of a weekday (7:00 to 19:00) parking is banned, by the text.
TIME = r"(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)|(noon)|(midnight)"


def minutes(m):
    if m.group(4):
        return 720
    if m.group(5):
        return 0
    h = int(m.group(1)) % 12 + (12 if m.group(3).startswith("p") else 0)
    return h * 60 + int(m.group(2) or 0)


def banned(times):
    """'day' (most of the day: no parking), 'peak' (rush hours only), or None (no effect on weekdays)."""
    t = times.lower()
    if "day of each month" in t or "day to the" in t:  # alternate-side parking by date: still parking
        return None
    if not t.strip() or "anytime" in t:
        return "day"
    if re.search(r"\b(sat|sun)", t) and not re.search(r"\b(mon|tue|wed|thu|fri|daily)", t):
        return None
    spans = []
    hits = list(re.finditer(TIME, t))
    for a, b in zip(hits[::2], hits[1::2]):
        s, e = minutes(a), minutes(b)
        spans += [(s, e)] if e > s else [(s, 1440), (0, e)]
    if not spans:
        return "day"
    cover = lambda lo, hi: sum(max(0, min(e, hi) - max(s, lo)) for s, e in spans)
    if cover(420, 1140) >= 0.6 * 720:
        return "day"
    if cover(420, 600) or cover(900, 1140):
        return "peak"
    return None


def sides(side):
    """Compass vectors of the sides an entry names; [] for both."""
    s = side.lower()
    found = [v for k, v in COMPASS.items() if k in s]
    return [] if "both" in s or "either" in s or len(found) != 1 else found


class Graph:
    def __init__(self, streets, to_xy):
        E = streets["edges"]
        n = streets["nodes"]
        self.xy = [to_xy(n[2 * i] / 1e5, n[2 * i + 1] / 1e5) for i in range(len(n) // 2)]
        self.E = E
        self.by_name = defaultdict(list)
        self.names_at = defaultdict(set)
        self.lines = []
        names = [norm(x) for x in streets["names"]]
        trail = streets["classes"].index("trail")
        for k in range(len(E["a"])):
            a, b = E["a"][k], E["b"][k]
            x, y = n[2 * a], n[2 * a + 1]
            pts = [self.xy[a]]
            g = streets["geom"][k]
            for j in range(0, len(g), 2):
                x += g[j]
                y += g[j + 1]
                pts.append(to_xy(x / 1e5, y / 1e5))
            pts.append(self.xy[b])
            self.lines.append(pts)
            if E["cls"][k] == trail or not names[E["name"][k]]:
                continue
            nm = names[E["name"][k]]
            self.by_name[nm].append(k)
            self.names_at[a].add(nm)
            self.names_at[b].add(nm)

    def nodes_of(self, street):
        return {v for k in self.by_name.get(street, []) for v in (self.E["a"][k], self.E["b"][k])}

    def junctions(self, street, cross):
        """Nodes of `street` where it meets `cross`: by name, else by the name's stem (Marmion Road for Marmion
        Avenue), else the node nearest the cross street when they come within 40 m without meeting."""
        crosses = [norm(c) for c in re.split(r"\s*/\s*", cross)]
        mine = self.nodes_of(street)
        found = [v for v in mine if any(c in self.names_at[v] for c in crosses)]
        if found:
            return found
        stems = {stem(c) for c in crosses}
        found = [v for v in mine if any(stem(nm) in stems for nm in self.names_at[v] if nm != street)]
        if found:
            return found
        best = None
        for c in crosses:
            for w in self.nodes_of(c):
                for v in mine:
                    d = math.dist(self.xy[v], self.xy[w])
                    if d < 40 and (best is None or d < best[0]):
                        best = (d, v)
        return [best[1]] if best else []

    def direction(self, street, v, want):
        """Unit vector along `street` at node v, pointing the compass way `want`."""
        ux = uy = 0
        for k in self.by_name[street]:
            a, b = self.E["a"][k], self.E["b"][k]
            if v not in (a, b):
                continue
            pts = self.lines[k] if a == v else self.lines[k][::-1]
            dx, dy = pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]
            d = math.hypot(dx, dy) or 1
            dx, dy = dx / d, dy / d
            if dx * want[0] + dy * want[1] < 0:
                dx, dy = -dx, -dy
            ux, uy = ux + dx, uy + dy
        d = math.hypot(ux, uy)
        return (ux / d, uy / d) if d else want


POINT = re.compile(r"(?:a point\s+)?(?:approximately\s+)?([\d.]+)\s*met(?:re|er)s?\s+(?:further\s+)?(north|south|east|west)\w*"
                   r"(?:\s+of\s+(.+))?$")
END = re.compile(r"the\s+(north|south|east|west)\w*\s+(?:end|limit|terminus)\s+of\s+(.+)$")
CURB = re.compile(r"(?:the\s+)?(?:north|south|east|west)\w*\s+curb(?:\s+line)?\s+of\s+(.+)$")


def anchors(g, street, text, ref=None):
    """Candidate points (x, y) for one end of an entry. ref: the other end's points, for 'a point N metres east'."""
    t = re.sub(r"\(.*?\)|\bthereof\b", " ", text.lower())
    t = re.sub(r"\b(a|and) \1\b", r"\1", t)
    t = re.sub(r"\b(north|south|east|west)\w* and (north|south|east|west)\w*", r"\1", t)
    t = re.sub(r"\s+", " ", t).strip(" .,")
    m = POINT.match(t)
    if m:
        dist, way, cross = float(m.group(1)), COMPASS[m.group(2)], m.group(3)
        if cross:
            out = []
            for v in g.junctions(street, cross):
                ux, uy = g.direction(street, v, way)
                out.append((g.xy[v][0] + ux * dist, g.xy[v][1] + uy * dist))
            return out
        if ref:
            return [(x + way[0] * dist, y + way[1] * dist) for x, y in ref[:1]]  # (roughly: along the compass)
        return []
    m = END.match(t)
    if m:
        way = COMPASS[m.group(1)]
        ns = g.nodes_of(norm(m.group(2))) or g.nodes_of(street)
        if not ns:
            return []
        v = max(ns, key=lambda v: g.xy[v][0] * way[0] + g.xy[v][1] * way[1])
        return [g.xy[v]]
    m = CURB.match(t)
    cross = m.group(1) if m else t
    return [g.xy[v] for v in g.junctions(street, cross)]


def stretch(g, street, between):
    """(p0, p1) for an entry's 'between', or None."""
    t = re.sub(r"\s+", " ", re.sub(r"\band and\b", "and", between.strip()))
    parts = [m.start() for m in re.finditer(r"\s+and\s+", t, re.I)]
    for at in parts:
        left = t[:at]
        right = re.sub(r"^\s+and\s+", "", t[at:], flags=re.I)
        a = anchors(g, street, left)
        if not a:
            continue
        b = anchors(g, street, right, ref=a)
        if not b:
            continue
        pairs = [(p, q) for p in a for q in b if math.dist(p, q) > 3]  # (a crescent meets one street twice)
        if pairs:
            p0, p1 = min(pairs, key=lambda pq: math.dist(*pq))
            if math.dist(p0, p1) < 5000:
                return p0, p1
    return None


def covered(pts, p0, p1):
    """Share of a polyline lying beside the segment p0-p1."""
    vx, vy = p1[0] - p0[0], p1[1] - p0[1]
    L2 = vx * vx + vy * vy
    tol = max(30.0, 0.2 * math.sqrt(L2))
    total = inside = 0.0
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        seg = math.hypot(x1 - x0, y1 - y0)
        steps = max(1, int(seg // 5))
        for s in range(steps):
            f = (s + 0.5) / steps
            x, y = x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
            t = ((x - p0[0]) * vx + (y - p0[1]) * vy) / L2
            if -0.02 <= t <= 1.02:
                d = math.hypot(x - p0[0] - t * vx, y - p0[1] - t * vy)
                if d <= tol:
                    inside += seg / steps
        total += seg
    return inside / total if total else 0


def side_bits(pts, compass):
    """Which side of an edge (along a->b) faces each compass way: bit 1 right, 2 left."""
    if not compass:
        return 3
    dx, dy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
    rx, ry = dy, -dx  # the right-hand normal
    return 1 if rx * compass[0][0] + ry * compass[0][1] > 0 else 2


def build_curbs(streets, rules, to_xy):
    """curb per edge (see the module notes) and a summary."""
    E = streets["edges"]
    cls = streets["classes"]
    n = len(E["a"])
    right = [0] * n
    left = [0] * n
    for k in range(n):
        if cls[E["cls"][k]] in NO_PARKING_CLASSES or (E["oneway"][k] and not streets["names"][E["name"][k]]):
            continue  # (ramps are classed with their road, but are one-way and unnamed: no parking there either)
        park = E["park"][k]
        right[k] = (2 if park & 1 else 0) if park & 4 else 2
        left[k] = (2 if park & 2 else 0) if park & 4 else 2
    g = Graph(streets, to_xy)
    stats = defaultdict(int)
    # Parking allowed (restricted periods) first, then the bans over them.
    for rule in sorted(rules, key=lambda r: r["kind"] != "yes"):
        effect = "yes" if rule["kind"] == "yes" else banned(rule["times"])
        if effect is None:
            stats["no effect on weekdays"] += 1
            continue
        street = norm(rule["street"])
        if street not in g.by_name:
            stats["street not found"] += 1
            continue
        se = stretch(g, street, rule["between"])
        if not se:
            stats["between not matched"] += 1
            continue
        stats["matched"] += 1
        compass = sides(rule["side"])
        for k in g.by_name[street]:
            if covered(g.lines[k], *se) < COVER:
                continue
            bits = side_bits(g.lines[k], compass)
            for bit, arr in ((1, right), (2, left)):
                if not bits & bit:
                    continue
                if effect == "yes":
                    arr[k] = max(arr[k], 2) if cls[E["cls"][k]] not in NO_PARKING_CLASSES else 0
                elif effect == "day":
                    arr[k] = 0
                else:
                    arr[k] = min(arr[k], 1)
            stats["edges set"] += 1
    curb = [r + 4 * l for r, l in zip(right, left)]
    summary = ", ".join(f"{k} {v}" for k, v in stats.items())
    return curb, summary
