"""Build the Toronto city pack for CityDev.

M0 scope: the city boundary and the inherited rail network (lines + stations).

Sources
- Rail geometry and the city boundary: OpenStreetMap via an Overpass API mirror (ODbL).
- Frequencies and vehicle types: the GTFS digest in ../../ttc-capacity-map/data.js.

Run from anywhere:  python citydev/pipeline/build_toronto.py
Add --refresh to re-download instead of using the cache in citydev/pipeline/.cache/.
"""

import argparse
from collections import defaultdict
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

from corridors import build_corridors
from jobs import CATEGORIES, QUERY as JOBS_QUERY, build_jobs
from streets import QUERY as STREETS_QUERY, build_streets
from paths import QUERY as PATHS_QUERY, build_paths
import buslanes
import curbs
from streettrack import build_street_track
from outside import query as outside_query, build_outside
from signals import QUERY as SIGNALS_QUERY, build_signals
from parking import QUERY as PARKING_QUERY, build_parking
from water import QUERY as WATER_QUERY, build_water
from railtrack import build_track
from buildings import Buildings
from gateways import build_gateways
from stops import build_line_stops
from demographics import zone_demographics
from destinations import (CAMPUS_QUERY, PURPOSES as DEST_PURPOSES, QUERY as DESTINATIONS_QUERY, build_destinations,
                          campus_outlines)
from zones import HEX_ACROSS_M, hex_centre, hex_of, load_census, load_da_outlines

HERE = Path(__file__).resolve().parent
TRANSIT = HERE.parent
REPO = TRANSIT.parent
CACHE = HERE / ".cache"
OUT = TRANSIT / "data" / "toronto"
GTFS_DIGEST = REPO / "ttc-capacity-map" / "data.js"

# overpass-api.de refuses this machine, so default to another public mirror.
OVERPASS_URL = os.environ.get("OVERPASS_URL", "https://maps.mail.ru/osm/tools/overpass/api/interpreter")
USER_AGENT = "citydev-pipeline/0.1"

TORONTO_RELATION = 324211  # City of Toronto, admin boundary
CLIP_BBOX = (43.50, -79.80, 44.00, -79.00)  # south, west, north, east: what we keep of regional lines
STATION_BBOX = (43.55, -79.70, 43.90, -79.10)

STREETCAR_RED = "#DA291C"

# Corrections where OSM's stop lists are wrong (station names after clean_name).
STOP_FIXES = {
    "GO-ST": {"add": ["Kennedy"], "remove": ["Danforth"]},
}

# One OSM route relation per direction-agnostic line (one direction is enough to draw it).
# gtfs: route id in the GTFS digest (frequencies, vehicles). osm: relation ids to union.
LINES = [
    dict(id="L1", gtfs="ttc:1", ref="1", name="Line 1 Yonge–University", mode="subway", osm=[102388]),
    dict(id="L2", gtfs="ttc:2", ref="2", name="Line 2 Bloor–Danforth", mode="subway", osm=[102386]),
    dict(id="L4", gtfs="ttc:4", ref="4", name="Line 4 Sheppard", mode="subway", osm=[7871815]),
    dict(id="L5", gtfs="ttc:5", ref="5", name="Line 5 Eglinton", mode="lrt", osm=[6549497]),
    dict(id="L6", gtfs="ttc:6", ref="6", name="Line 6 Finch West", mode="lrt", osm=[19931999]),
    dict(id="501", gtfs="ttc:501", ref="501", name="501 Queen", mode="streetcar", osm=[10722108]),
    dict(id="503", gtfs="ttc:503", ref="503", name="503 Kingston Rd", mode="streetcar", osm=[72293]),
    dict(id="504", gtfs="ttc:504", ref="504", name="504 King", mode="streetcar", osm=[7904594, 7904516]),
    dict(id="505", gtfs="ttc:505", ref="505", name="505 Dundas", mode="streetcar", osm=[72295]),
    dict(id="506", gtfs="ttc:506", ref="506", name="506 Carlton", mode="streetcar", osm=[72296]),
    dict(id="507", gtfs="ttc:507", ref="507", name="507 Long Branch", mode="streetcar", osm=[10722106]),
    dict(id="508", gtfs="ttc:508", ref="508", name="508 Lake Shore", mode="streetcar", osm=[]),  # not in OSM: GTFS shape
    dict(id="509", gtfs="ttc:509", ref="509", name="509 Harbourfront", mode="streetcar", osm=[72297]),
    dict(id="510", gtfs="ttc:510", ref="510", name="510 Spadina", mode="streetcar", osm=[72298, 7904545]),
    dict(id="511", gtfs="ttc:511", ref="511", name="511 Bathurst", mode="streetcar", osm=[936033]),
    dict(id="512", gtfs="ttc:512", ref="512", name="512 St Clair", mode="streetcar", osm=[10831037]),
    dict(id="GO-LW", gtfs="go:09261126-LW", ref="LW", name="GO Lakeshore West", mode="regional", osm=[142750], colour="#98002E"),
    dict(id="GO-LE", gtfs="go:09261126-LE", ref="LE", name="GO Lakeshore East", mode="regional", osm=[207770]),
    dict(id="GO-MI", gtfs="go:09261126-MI", ref="MI", name="GO Milton", mode="regional", osm=[149440]),
    dict(id="GO-KI", gtfs="go:09261126-GT", ref="KI", name="GO Kitchener", mode="regional", osm=[113816]),
    dict(id="GO-BR", gtfs="go:09261126-BR", ref="BR", name="GO Barrie", mode="regional", osm=[148585]),
    dict(id="GO-RH", gtfs="go:09261126-RH", ref="RH", name="GO Richmond Hill", mode="regional", osm=[365949]),
    dict(id="GO-ST", gtfs="go:09261126-ST", ref="ST", name="GO Stouffville", mode="regional", osm=[166145]),
    dict(id="UP", gtfs="up:UP", ref="UP", name="UP Express", mode="regional", osm=[7641341]),
]

# Every GO and UP line ends at one shared point on Union's main corridor, so the terminal draws cleanly.
UNION_TERMINAL = [-79.38032, 43.64452]
UNION_LINES = ["GO-LW", "GO-LE", "GO-MI", "GO-KI", "GO-BR", "GO-RH", "GO-ST", "UP"]
# A line that stops short of the terminal follows this neighbour in (UP shares Kitchener's corridor).
UNION_FOLLOW = {"UP": "GO-KI"}

# Left-to-right order of lines sharing a corridor (left = north on east-west track).
CORRIDOR_ORDER = [
    "L1", "L2", "L4", "L5", "L6",
    "GO-BR", "UP", "GO-KI", "GO-MI", "GO-RH", "GO-ST", "GO-LE", "GO-LW",
    "512", "506", "505", "501", "504", "508", "503", "510", "511", "509", "507",
]

# Generic vehicle labels (no manufacturer names, per SPEC §6.8).
VEHICLE_LABELS = {
    "TR6": "6-car subway train",
    "T1_6": "6-car subway train (older fleet)",
    "TR4": "4-car subway train",
    "LFLRV": "2-car LRT train",
    "LRV48": "48 m LRT vehicle",
    "TTC_LFSC": "30 m low-floor streetcar",
    "TTC_BUS": "12 m bus (replacing streetcars)",
    "GO_T10": "10-car bilevel train",
    "GO_T12": "12-car bilevel train",
    "GO_T8": "8-car bilevel train",
    "UP_TRAIN": "3-car airport train",
}


# ---------------------------------------------------------------- fetching

def overpass(query, cache_name, refresh):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / cache_name
    if path.exists() and not refresh:
        return json.loads(path.read_text(encoding="utf-8"))
    body = urllib.parse.urlencode({"data": query}).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request(OVERPASS_URL, data=body, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=900) as resp:
                text = resp.read().decode("utf-8")
            data = json.loads(text)
            path.write_text(text, encoding="utf-8")
            return data
        except Exception as exc:  # network hiccup or an HTML error page
            print(f"  overpass attempt {attempt + 1} failed: {exc}", file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    sys.exit("Overpass failed three times; try again later or set OVERPASS_URL to another mirror.")


def load_gtfs_digest():
    text = GTFS_DIGEST.read_text(encoding="utf-8")
    start = text.index("{")
    end = text.rindex("}") + 1
    return json.loads(text[start:end])


# ---------------------------------------------------------------- geometry helpers

LAT0 = 43.7
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540


def to_xy(lon, lat):
    return (lon * KX, lat * KY)


def from_xy(x, y):
    return (x / KX, y / KY)


def seg_dist(p, a, b):
    ax, ay = a
    bx, by = b
    px, py = p
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify(coords, tol_m):
    """Douglas–Peucker on [lon, lat] points with a tolerance in metres."""
    if len(coords) < 3:
        return coords
    xy = [to_xy(*c) for c in coords]
    keep = [False] * len(coords)
    keep[0] = keep[-1] = True
    stack = [(0, len(coords) - 1)]
    while stack:
        i, j = stack.pop()
        best, idx = 0.0, -1
        for k in range(i + 1, j):
            d = seg_dist(xy[k], xy[i], xy[j])
            if d > best:
                best, idx = d, k
        if best > tol_m and idx > 0:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [c for c, k in zip(coords, keep) if k]


def rnd(c):
    return [round(c[0], 5), round(c[1], 5)]


def in_bbox(c, bbox):
    s, w, n, e = bbox
    return s <= c[1] <= n and w <= c[0] <= e


def clip_path(coords, bbox):
    """Split a path into the runs that lie inside bbox."""
    runs, cur = [], []
    for c in coords:
        if in_bbox(c, bbox):
            cur.append(c)
        elif cur:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    return [r for r in runs if len(r) >= 2]


def merge_paths(paths):
    """Greedily join paths that share endpoints (OSM ways -> longer lines)."""
    paths = [list(p) for p in paths if len(p) >= 2]
    key = lambda c: (round(c[0], 6), round(c[1], 6))
    merged = True
    while merged:
        merged = False
        ends = {}
        for i, p in enumerate(paths):
            ends.setdefault(key(p[0]), []).append(i)
            ends.setdefault(key(p[-1]), []).append(i)
        for k, idxs in ends.items():
            if len(idxs) != 2 or idxs[0] == idxs[1]:
                continue
            a, b = paths[idxs[0]], paths[idxs[1]]
            if key(a[-1]) != k:
                a.reverse()
            if key(b[0]) != k:
                b.reverse()
            joined = a + b[1:]
            paths = [p for i, p in enumerate(paths) if i not in idxs] + [joined]
            merged = True
            break
    return paths


def point_in_ring(pt, ring):
    x, y = pt
    inside = False
    for i in range(len(ring)):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % len(ring)]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


# ---------------------------------------------------------------- track network (gap filling)

class TrackGraph:
    """Every OSM rail/subway/light-rail/tram way in the clip box, as a graph keyed by coordinates.

    Route relations sometimes miss a few ways (new junctions, rebuilt corridors), which leaves gaps in a
    line. We close each gap with the shortest path along real track.
    """

    def __init__(self, ways):
        self.adj = {}
        self.pt = {}
        for coords in ways:
            for a, b in zip(coords, coords[1:]):
                ka, kb = self.key(a), self.key(b)
                if ka == kb:
                    continue
                w = math.dist(to_xy(*a), to_xy(*b))
                self.adj.setdefault(ka, []).append((kb, w))
                self.adj.setdefault(kb, []).append((ka, w))
                self.pt[ka], self.pt[kb] = a, b
        # Grid index for snapping.
        self.grid = {}
        for k, c in self.pt.items():
            x, y = to_xy(*c)
            self.grid.setdefault((int(x // 200), int(y // 200)), []).append(k)

    @staticmethod
    def key(c):
        return (round(c[0], 7), round(c[1], 7))

    def candidates(self, c, max_m=40):
        """Track nodes within max_m of c, nearest first."""
        x, y = to_xy(*c)
        gx, gy = int(x // 200), int(y // 200)
        found = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for k in self.grid.get((gx + dx, gy + dy), ()):
                    d = math.dist((x, y), to_xy(*self.pt[k]))
                    if d <= max_m:
                        found.append((d, k))
        return [k for _, k in sorted(found)]

    def snap(self, c, max_m=40):
        found = self.candidates(c, max_m)
        return found[0] if found else None

    def route_keys(self, ka, kb, limit_m):
        import heapq
        dist, prev, heap = {ka: 0.0}, {}, [(0.0, ka)]
        while heap:
            d, k = heapq.heappop(heap)
            if k == kb:
                break
            if d > dist.get(k, 1e18) or d > limit_m:
                continue
            for n, w in self.adj.get(k, ()):
                nd = d + w
                if nd < dist.get(n, 1e18):
                    dist[n], prev[n] = nd, k
                    heapq.heappush(heap, (nd, n))
        if kb not in dist:
            return None
        out, k = [kb], kb
        while k != ka:
            k = prev[k]
            out.append(k)
        return list(reversed(out))

    def route(self, a, b, limit_m, snap_m=40):
        """Shortest path between two coordinates along track, or None.

        Tries the nearest few track nodes at each end, because streetcar and double tracks are mapped as
        separate one-direction ways that only connect far away.
        """
        for ka in self.candidates(a, snap_m)[:6]:
            for kb in self.candidates(b, snap_m)[:6]:
                keys = self.route_keys(ka, kb, limit_m)
                if keys:
                    return [list(self.pt[k]) for k in keys]
        return None


def load_track_raw(refresh):
    s, w, n, e = CLIP_BBOX
    query = (f"[out:json][timeout:300];"
             f"way[railway~\"^(rail|subway|light_rail|tram|construction)$\"]({s},{w},{n},{e});out geom;")
    return overpass(query, "track_network.json", refresh)


def load_track_graph(refresh):
    data = load_track_raw(refresh)
    ways = [[[p["lon"], p["lat"]] for p in el["geometry"]] for el in data["elements"] if el.get("geometry")]
    return TrackGraph(ways)


def fill_gaps(paths, graph, name, max_gap_m=3000):
    """Close gaps inside ONE route relation, which should be a single continuous path.

    Only truly loose ends count (an end more than 15 m from every other piece). Mutually nearest loose ends
    are joined along real track, closest pairs first, until two loose ends remain: the line's termini.
    """
    def loose_ends(paths):
        out = []
        for i, p in enumerate(paths):
            for end in (0, -1):
                c = to_xy(*p[end])
                touching = any(
                    math.dist(c, to_xy(*q_pt)) <= 15
                    for j, q in enumerate(paths) if j != i for q_pt in q[:: max(1, len(q) // 400)] + [q[-1]]
                )
                if not touching:
                    out.append((i, end))
        return out

    while len(paths) > 1:
        ends = loose_ends(paths)
        if len(ends) <= 2:
            break
        nearest = {}
        for i, end in ends:
            c = to_xy(*paths[i][end])
            best = None
            for j, end2 in ends:
                if j == i:
                    continue
                d = math.dist(c, to_xy(*paths[j][end2]))
                if best is None or d < best[0]:
                    best = (d, j, end2)
            if best:
                nearest[(i, end)] = best
        pair = None
        for (i, end), (d, j, end2) in sorted(nearest.items(), key=lambda kv: kv[1][0]):
            if d <= max_gap_m and nearest.get((j, end2), (0, None, None))[1:] == (i, end):
                pair = (i, end, j, end2, d)
                break
        if pair is None:
            break
        i, end, j, end2, d = pair
        a, b = paths[i][end], paths[j][end2]
        link = graph.route(a, b, limit_m=3 * d + 1500)
        if link is None:
            if d > 300 and (in_bbox(a, CLIP_BBOX) or in_bbox(b, CLIP_BBOX)):
                print(f"  warning: {name}: no track between {a} and {b} ({d:.0f} m), drawn straight", file=sys.stderr)
            link = [a, b]
        pi = paths[i] if end == -1 else paths[i][::-1]
        pj = paths[j] if end2 == 0 else paths[j][::-1]
        joined = pi + link[1:-1] + pj
        paths = [p for k, p in enumerate(paths) if k not in (i, j)] + [joined]
    return paths


def route_through(points, graph, name):
    """Turn a coarse shape (GTFS) into track geometry by routing between consecutive points."""
    out = [points[0]]
    for a, b in zip(points, points[1:]):
        a = out[-1]  # continue from where the last link ended, so we stay on the same track
        d = math.dist(to_xy(*a), to_xy(*b))
        link = graph.route(a, b, limit_m=3 * d + 800, snap_m=90)
        if link is None:
            print(f"  warning: {name}: shape point off track near {b}", file=sys.stderr)
            out.append(b)
        else:
            out.extend(link[1:])
    return out


def terminate_at(path_list, hub, graph, name, reach_m=400):
    """Make the path end that is near `hub` finish exactly at hub: cut it where it passes the hub, or extend it
    along track if it stops short."""
    hx = to_xy(*hub)
    out = []
    short = []  # indexes of paths that stopped short and were extended
    for path in path_list:
        ends = [(math.dist(to_xy(*path[0]), hx), 0), (math.dist(to_xy(*path[-1]), hx), -1)]
        d_end, which = min(ends)
        if d_end > reach_m or d_end < 5:
            out.append(path)
            continue
        p = path if which == -1 else path[::-1]  # the hub end is last
        # Closest point to the hub on any segment.
        best = (1e18, None, None)
        for i, (a, b) in enumerate(zip(p, p[1:])):
            ax, ay = to_xy(*a)
            bx, by = to_xy(*b)
            dx, dy = bx - ax, by - ay
            L2 = dx * dx + dy * dy or 1
            t = max(0.0, min(1.0, ((hx[0] - ax) * dx + (hx[1] - ay) * dy) / L2))
            q = (ax + t * dx, ay + t * dy)
            dist = math.dist(q, hx)
            if dist < best[0]:
                best = (dist, i, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
        dist, i, q = best
        if dist <= 100 and i is not None and i < len(p) - 2 or (i == len(p) - 2 and q != p[-1]):
            p = p[: i + 1] + [q]  # passes the hub: cut level with it, on its own track
        else:
            link = graph.route(p[-1], hub, limit_m=3 * d_end + 1000, snap_m=60)
            if link is not None and len(link) >= 2 and len(p) >= 2:
                # A route that starts by reversing (off a spur platform) would draw a hairpin: hop straight.
                ax, ay = to_xy(*p[-2]); bx, by = to_xy(*p[-1])
                k = next((k for k in range(1, len(link)) if math.dist(to_xy(*link[k]), (bx, by)) > 10), None)
                if k is not None:
                    cx, cy = to_xy(*link[k])
                    if (bx - ax) * (cx - bx) + (by - ay) * (cy - by) < 0:
                        link = None
            if link is None:
                link = [p[-1], list(hub)]
            p = p + link[1:]
            short.append(len(out))
        out.append(p if which == -1 else p[::-1])
    return out, short


def follow_reference(path, hub, refs, near_m=30, window=(250, 2500)):
    """`path` ends at hub after stopping short of it on its own spur. Pick the ref it runs alongside longest
    (UP beside Kitchener, say), find where it splits off from that ref heading inbound, and follow the ref in
    from there, so the approach is clean."""
    hx = to_xy(*hub)
    p = path if math.dist(to_xy(*path[-1]), hx) < math.dist(to_xy(*path[0]), hx) else path[::-1]
    oriented = [r if math.dist(to_xy(*r[-1]), hx) < math.dist(to_xy(*r[0]), hx) else r[::-1] for r in refs]
    in_window = [i for i, c in enumerate(p[:-1]) if window[0] <= math.dist(to_xy(*c), hx) <= window[1]]

    def near_seg(v, r):
        for j, (a, b) in enumerate(zip(r, r[1:])):
            if seg_dist(v, to_xy(*a), to_xy(*b)) <= near_m:
                return j
        return None

    best = max(oriented, key=lambda r: sum(near_seg(to_xy(*p[i]), r) is not None for i in in_window), default=None)
    if best is None:
        return path
    last = None
    for i in in_window:
        j = near_seg(to_xy(*p[i]), best)
        if j is None:
            if last is not None:
                break  # split off here: follow the ref from the last point we were alongside it
            continue
        last = (i, j)
    if last is None:
        return path
    i, j = last
    out = p[: i + 1] + best[j + 1:]
    return out if p is path else out[::-1]


# ---------------------------------------------------------------- boundary

def build_boundary(refresh):
    data = overpass(f"[out:json][timeout:120];rel({TORONTO_RELATION});out geom;", "boundary.json", refresh)
    rel = data["elements"][0]
    name = rel.get("tags", {}).get("name")
    if name != "Toronto":
        sys.exit(f"Relation {TORONTO_RELATION} is {name!r}, not Toronto")
    ways = [[[p["lon"], p["lat"]] for p in m["geometry"]]
            for m in rel["members"] if m["type"] == "way" and m.get("role") == "outer" and m.get("geometry")]
    rings = [p for p in merge_paths(ways) if len(p) >= 4]
    rings = [simplify(r, 15) for r in rings]
    rings.sort(key=len, reverse=True)
    feature = {
        "type": "Feature",
        "properties": {"name": "City of Toronto"},
        "geometry": {"type": "MultiPolygon", "coordinates": [[[rnd(c) for c in r]] for r in rings]},
    }
    return feature, rings


# ---------------------------------------------------------------- rail

def build_lines(gtfs, graph, refresh):
    ids = sorted({r for line in LINES for r in line["osm"]})
    query = f"[out:json][timeout:180];rel(id:{','.join(map(str, ids))});out geom;"
    data = overpass(query, "rail_relations.json", refresh)
    rels = {e["id"]: e for e in data["elements"] if e["type"] == "relation"}
    routes = {r["id"]: r for r in gtfs["routes"]}
    loads = gtfs["loads"]

    out = []
    for spec in LINES:
        paths = []
        stops = []
        colour = spec.get("colour")
        for rid in spec["osm"]:
            rel = rels.get(rid)
            if rel is None:
                sys.exit(f"OSM relation {rid} for {spec['name']} not found")
            colour = colour or rel.get("tags", {}).get("colour")
            rel_paths = []
            for m in rel["members"]:
                role = m.get("role", "")
                if m["type"] == "way" and m.get("geometry") and role in ("", "forward", "backward"):
                    rel_paths.append([[p["lon"], p["lat"]] for p in m["geometry"] if p])
                elif m["type"] == "node" and (role.startswith("stop") or role.startswith("platform")):
                    stops.append([m["lon"], m["lat"]])
                elif m["type"] == "way" and role.startswith("platform") and m.get("geometry"):
                    stops.extend([p["lon"], p["lat"]] for p in m["geometry"] if p)
            # Close gaps per relation (before clipping, so the clip edge isn't mistaken for a gap).
            paths.extend(fill_gaps(merge_paths(rel_paths), graph, f"{spec['name']} (relation {rid})"))
        gt = routes[spec["gtfs"]]
        if not paths:  # no OSM relation: route the GTFS shape along real track
            shape = [[lon, lat] for lat, lon in gt["geom"][0]]
            paths = [route_through(shape, graph, spec["name"])]
        if spec["mode"] == "streetcar":
            colour = STREETCAR_RED
        clipped = []
        for p in merge_paths(paths):
            clipped.extend(clip_path(p, CLIP_BBOX))
        paths = [[rnd(c) for c in simplify(p, 2)] for p in merge_paths(clipped)]

        weekday = gt["hourly"]["weekday"]
        trips = weekday["n"]
        vehicle = gt["vehicle"]
        cap = loads.get(vehicle, {}).get("peak")
        out.append({
            "id": spec["id"],
            "ref": spec["ref"],
            "name": spec["name"],
            "mode": spec["mode"],
            "colour": (colour or "#888888").upper(),
            "vehicle": {"code": vehicle, "label": VEHICLE_LABELS.get(vehicle, vehicle), "capacity": cap},
            "weekdayTripsPerHour": trips,
            "weekdayCapacityPerHour": weekday["std"],
            "tripsPerHour": {k: gt["hourly"].get(k, {}).get("n", [0] * 24) for k in ("weekday", "saturday", "sunday")},
            "paths": paths,
            "_stops": [to_xy(*c) for c in stops if in_bbox(c, CLIP_BBOX)],
        })
    return out


STATION_SUFFIXES = [r" Station - Subway$", r" Station LRT$", r" Station$", r" GO/UP$", r"^UP Express "]


def clean_name(name):
    for pat in STATION_SUFFIXES:
        name = re.sub(pat, "", name)
    return name.strip()


def build_stations(gtfs, lines, rings):
    by_agency = {
        "ttc": [l for l in lines if l["mode"] in ("subway", "lrt")],
        "go": [l for l in lines if l["id"].startswith("GO-")],
        "up": [l for l in lines if l["id"] == "UP"],
    }
    reach = {"ttc": 150, "go": 300, "up": 300}
    city = [[to_xy(*c) for c in r] for r in rings]

    raw = []
    for st in gtfs["stations"]:
        ag = st["agency"]
        if ag not in by_agency:
            continue
        c = [st["lon"], st["lat"]]
        if not in_bbox(c, STATION_BBOX):
            continue
        p = to_xy(*c)
        inside = any(point_in_ring(p, r) for r in city)
        if ag == "go" and not inside:
            continue  # GO stations outside the city are not stops (SPEC §4.2)
        served = []
        for line in by_agency[ag]:
            if line["_stops"]:  # OSM stop/platform members: only lines that actually stop here
                near = min(math.dist(p, q) for q in line["_stops"])
                if near <= reach[ag]:
                    served.append(line["id"])
            else:  # no stop members: fall back to distance from the track
                best = min(
                    (seg_dist(p, to_xy(*a), to_xy(*b)) for path in line["paths"] for a, b in zip(path, path[1:])),
                    default=1e9,
                )
                if best <= reach[ag]:
                    served.append(line["id"])
        name = clean_name(st["name"])
        for line_id, fix in STOP_FIXES.items():
            if line_id in [l["id"] for l in by_agency[ag]]:
                if name in fix.get("add", []) and line_id not in served:
                    served.append(line_id)
                if name in fix.get("remove", []) and line_id in served:
                    served.remove(line_id)
        if served:
            raw.append({"name": clean_name(st["name"]), "agency": ag, "xy": p, "c": c, "lines": served, "inside": inside})

    # Group entries within 220 m into one station (platforms of one interchange).
    parent = list(range(len(raw)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(raw)):
        for j in range(i + 1, len(raw)):
            if math.dist(raw[i]["xy"], raw[j]["xy"]) <= 220:
                parent[find(i)] = find(j)
    groups = {}
    for i, r in enumerate(raw):
        groups.setdefault(find(i), []).append(r)

    # Platforms of one station can sit further apart than 220 m (UP at Union): merge same-name groups.
    merged = []
    for members in groups.values():
        names = {m["name"] for m in members}
        for g in merged:
            if names & {m["name"] for m in g} and min(math.dist(a["xy"], b["xy"]) for a in g for b in members) <= 600:
                g.extend(members)
                break
        else:
            merged.append(list(members))

    stations = []
    for members in merged:
        names = []
        for m in sorted(members, key=lambda m: ("ttc", "go", "up").index(m["agency"])):
            if m["name"] not in names:
                names.append(m["name"])
        name = "-".join(names) if all(m["agency"] == "ttc" for m in members) else names[0]
        if names == ["Bloor", "Yonge"] or names == ["Yonge", "Bloor"]:
            name = "Bloor-Yonge"
        lines_served = []
        for m in members:
            for l in m["lines"]:
                if l not in lines_served:
                    lines_served.append(l)
        lon = sum(m["c"][0] for m in members) / len(members)
        lat = sum(m["c"][1] for m in members) / len(members)
        stations.append({
            "name": name,
            "lon": round(lon, 5),
            "lat": round(lat, 5),
            "lines": lines_served,
            "inCity": any(m["inside"] for m in members),
        })
    stations.sort(key=lambda s: s["name"])
    for i, s in enumerate(stations):
        s["id"] = f"S{i:03d}"
    return stations


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true", help="re-download instead of using the cache")
    ap.add_argument("--only", default="rail,track,streets,paths,streettrack,outside,signals,parking,water,zones,gateways",
                    help="comma-separated layers to rebuild: rail, track, streets, paths (reads streets.json), streettrack, outside, signals, parking, water, zones, gateways (default: "
                         "all; track and streettrack read rail.json, streettrack also streets.json; signals, zones and gateways read streets.json, gateways also "
                         "rail.json)")
    args = ap.parse_args()
    only = set(args.only.split(","))

    OUT.mkdir(parents=True, exist_ok=True)
    print("boundary...")
    boundary, rings = build_boundary(args.refresh)
    (OUT / "boundary.geojson").write_text(json.dumps(boundary, separators=(",", ":")), encoding="utf-8")
    if "rail" in only:
        build_rail(args.refresh, rings)
    if "track" in only:
        print("track under the lines...")
        track, summary = build_track(load_track_raw(args.refresh), json.loads((OUT / "rail.json").read_text(encoding="utf-8")), to_xy,
                                     overpass(STREETS_QUERY.format(rel=TORONTO_RELATION), "streets-bike.json", args.refresh))
        write_json("track.json", track)
        print(f"  {summary}")
    if "streets" in only:
        print("streets...")
        raw = overpass(STREETS_QUERY.format(rel=TORONTO_RELATION), "streets-bike.json", args.refresh)
        cycling = json.loads(open_data("cycling-network.geojson", args.refresh).read_text(encoding="utf-8"))
        streets, summary = build_streets(raw, to_xy, cycling)
        print(f"  {summary}")
        print("street parking from the by-laws...")
        streets["edges"]["curb"], summary = curbs.build_curbs(streets, load_curb_rules(args.refresh), to_xy)
        print(f"  {summary}")
        add_bus_lanes(streets)
        write_json("streets.json", streets)
        print("bike share...")
        write_json("bikeshare.json", build_bikeshare())
    if "paths" in only:
        print("footpaths...")
        raw = overpass(PATHS_QUERY.format(rel=TORONTO_RELATION), "paths.json", args.refresh)
        paths, summary = build_paths(raw, json.loads((OUT / "streets.json").read_text(encoding="utf-8")), to_xy)
        write_json("paths.json", paths)
        print(f"  {summary}")
    if "buslanes" in only and "streets" not in only:  # (on the streets already built)
        streets = json.loads((OUT / "streets.json").read_text(encoding="utf-8"))
        add_bus_lanes(streets)
        write_json("streets.json", streets)
    if "streettrack" in only:
        print("streetcar and LRT track at street level...")
        track, summary = build_street_track(load_track_raw(False), json.loads((OUT / "rail.json").read_text(encoding="utf-8")),
                                            json.loads((OUT / "streets.json").read_text(encoding="utf-8")), to_xy, from_xy)
        write_json("streettrack.json", track)
        print(f"  {summary}")
    if "outside" in only:
        print("roads past the boundary to hubs...")
        city_raw = overpass(STREETS_QUERY.format(rel=TORONTO_RELATION), "streets-bike.json", False)
        raw = overpass(outside_query(TORONTO_RELATION, city_raw["osm3s"]["timestamp_osm_base"]), "outside.json", args.refresh)
        city = [[to_xy(*c) for c in r] for r in rings]
        outside, summary = build_outside(raw, city_raw, to_xy, lambda lon, lat: any(point_in_ring(to_xy(lon, lat), r) for r in city),
                                         json.loads((OUT / "streets.json").read_text(encoding="utf-8")))
        write_json("outside.json", outside)
        print(f"  {summary}")
    if "parking" in only:
        print("parking lots...")
        raw = overpass(PARKING_QUERY.format(rel=TORONTO_RELATION), "parking.json", args.refresh)
        lots, summary = build_parking(raw, to_xy, simplify)
        write_json("parking.json", lots)
        print(f"  {summary}")
    if "water" in only:
        print("water...")
        raw = overpass(WATER_QUERY.format(rel=TORONTO_RELATION), "water.json", args.refresh)
        water, summary = build_water(raw, to_xy, simplify)
        write_json("water.json", water)
        print(f"  {summary}")
    if "signals" in only:
        print("traffic signals...")
        raw = overpass(SIGNALS_QUERY.format(rel=TORONTO_RELATION), "signals.json", args.refresh)
        signals, summary = build_signals(raw, json.loads((OUT / "streets.json").read_text(encoding="utf-8")), to_xy)
        write_json("signals.json", signals)
        print(f"  {summary}")
    if "zones" in only:
        build_zone_layer(args.refresh)
    if "gateways" in only:
        print("gateways...")
        gateways, summary = build_gateways(boundary, json.loads((OUT / "streets.json").read_text(encoding="utf-8")),
                                           json.loads((OUT / "rail.json").read_text(encoding="utf-8")), to_xy)
        write_json("gateways.json", {"gateways": gateways})
        print(f"  {summary}")
    report_sizes()


# Open data the pipeline fetches itself (Toronto Open Data, CKAN; free, no key).
CKAN = "https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/package_show?id="
OPEN_DATA = {
    "tes-2024.xlsx": ("toronto-employment-survey-summary-tables", lambda r: "2024" in r["name"]),
    "secondary-plans.geojson": ("secondary-plans",
                                lambda r: r["format"].lower() == "geojson" and "4326" in r["name"]),
    "cycling-network.geojson": ("cycling-network", lambda r: r["name"] == "cycling-network - 4326.geojson"),
    "nbhd-2021.xlsx": ("neighbourhood-profiles", lambda r: r["name"] == "neighbourhood-profiles-2021-158-model"),
    "nbhd-2016.csv": ("neighbourhood-profiles", lambda r: r["name"] == "neighbourhood-profiles-2016-140-model.csv"),
    "neighbourhoods.geojson": ("neighbourhoods", lambda r: r["name"] == "Neighbourhoods - 4326.geojson"),
    "neighbourhoods-140.geojson": ("neighbourhoods",
                                   lambda r: r["name"] == "Neighbourhoods - historical 140 - 4326.geojson"),
}
CENSUS_ZIP = "2021_92-151_X.zip"
DA_OUTLINES_ZIP = "lda_000b21a_e.zip"  # optional: without it, buildings go to the nearest DA point


def add_bus_lanes(streets):
    """busHrs on each edge: reserved lanes from the by-law (buslanes.py; the street track first, for right-of-ways)."""
    print("bus lanes from the by-laws...")
    load_curb_rules(False)  # (fetches the by-law file if it isn't here)
    entries = buslanes.load_entries(CACHE / "bylaws", CACHE / "bylaws" / "schedules.json")
    track = json.loads((OUT / "streettrack.json").read_text(encoding="utf-8"))
    streets["edges"]["busHrs"], summary = buslanes.build_bus_lanes(streets, entries, track, to_xy)
    print(f"  {summary}")


def load_curb_rules(refresh):
    """The parking entries in force from the City's by-law schedules (curbs.py): the 1.1 GB file is fetched once
    and boiled down to a small cache."""
    rules, raw = CACHE / "bylaws" / "curb-rules.json", CACHE / "bylaws" / "schedules.json"
    if rules.exists() and not refresh:
        return json.loads(rules.read_text(encoding="utf-8"))
    raw.parent.mkdir(exist_ok=True)
    if refresh or not raw.exists():
        curbs.download(raw, USER_AGENT)
    out = curbs.extract(raw)
    rules.write_text(json.dumps(out), encoding="utf-8")
    return out


def open_data(name, refresh):
    path = CACHE / name
    if path.exists() and not refresh:
        return path
    package, pick = OPEN_DATA[name]
    with urllib.request.urlopen(urllib.request.Request(CKAN + package, headers={"User-Agent": USER_AGENT})) as r:
        url = next(x["url"] for x in json.load(r)["result"]["resources"] if pick(x))
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": USER_AGENT})) as r:
        path.write_bytes(r.read())
    return path


# Buildings come in longitude strips: the whole city in one Overpass request is refused as too busy.
BUILDING_STRIPS = [-79.64, -79.54, -79.46, -79.40, -79.34, -79.26, -79.18, -79.11]
BUILDINGS_QUERY = """[out:json][timeout:600];
area(3600{rel})->.city;
(way["building"](area.city)(43.57,{w},43.86,{e}); relation["building"](area.city)(43.57,{w},43.86,{e}););
out tags bb;
"""


def largest_remainder(values, total):
    """Round values to whole numbers that add up to round(total)."""
    whole = [int(v) for v in values]
    order = sorted(range(len(values)), key=lambda i: whole[i] - values[i])
    for i in order[:max(0, round(total) - sum(whole))]:
        whole[i] += 1
    return whole


BIKESHARE_GBFS = "https://tor.publicbikesystem.net/ube/gbfs/v1/en/station_information"  # free, no key


def build_bikeshare():
    """Bike Share Toronto docks, live from the open GBFS feed (always fetched fresh)."""
    req = urllib.request.Request(BIKESHARE_GBFS, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        stations = json.load(r)["data"]["stations"]
    out = {"fields": ["name", "lon", "lat", "docks"],
           "stations": [[s["name"].strip(), round(s["lon"], 5), round(s["lat"], 5), s.get("capacity", 0)]
                        for s in stations]}
    print(f"  {len(stations)} stations, {sum(s.get('capacity', 0) for s in stations):,} docks")
    return out


def build_zone_layer(refresh):
    census = CACHE / CENSUS_ZIP
    if not census.exists():
        sys.exit(f"Missing {census}. Download the 2021 Geographic Attribute File ({CENSUS_ZIP}) from Statistics "
                 "Canada (census-recensement/2021/geo/aip-pia/attribute-fichiers) in a browser and put it there.")
    print("buildings...")
    elements = []
    for i, (w, e) in enumerate(zip(BUILDING_STRIPS, BUILDING_STRIPS[1:])):
        q = BUILDINGS_QUERY.format(rel=TORONTO_RELATION, w=w, e=e)
        elements += overpass(q, f"buildings-{i}.json", refresh)["elements"]
    blds = Buildings(elements, to_xy)
    print(f"  {len(blds.key):,} buildings that can hold people or jobs")
    print("residents...")
    das = load_census(census)
    outlines = None
    if (CACHE / DA_OUTLINES_ZIP).exists():
        outlines = load_da_outlines(CACHE / DA_OUTLINES_ZIP, das)
    else:
        print(f"  no {DA_OUTLINES_ZIP} in the cache: matching buildings to census areas by distance instead. For "
              "exact outlines, download the 2021 dissemination area cartographic boundary file (shapefile) from "
              "Statistics Canada into the cache.")
    stats = blds.place_residents(das, to_xy, outlines)
    print(f"  {len(das)} census areas ({'by outline' if outlines else 'by distance'}), "
          f"{sum(d['pop'] for d in das.values()):,} residents; areas housed in {stats}")
    print("jobs...")
    raw = overpass(JOBS_QUERY.format(rel=TORONTO_RELATION), "jobs.json", refresh)
    workplaces, summary = build_jobs(raw, to_xy, open_data("tes-2024.xlsx", refresh),
                                     open_data("secondary-plans.geojson", refresh))
    print(f"  {summary}")
    print(f"  placed: {blds.place_jobs(workplaces, to_xy)}")

    # Zones: every hex with a street node or an occupied building.
    occupied = blds.occupied()
    by_zone = defaultdict(list)
    for b in occupied:
        by_zone[hex_of(*to_xy(b[0], b[1]))].append(b)
    streets = json.loads((OUT / "streets.json").read_text(encoding="utf-8"))
    flat = streets["nodes"]
    cells = set(by_zone) | {hex_of(*to_xy(flat[i] / 1e5, flat[i + 1] / 1e5)) for i in range(0, len(flat), 2)}
    keys = sorted(cells, key=lambda c: (c[1], c[0]))
    centres = [hex_centre(q, r) for q, r in keys]
    zone_jobs = {cat: [] for cat in CATEGORIES}
    b_lon, b_lat, b_res, b_jobs, b_cat, counts = [], [], [], [], [], []
    for c in keys:
        bs = sorted(by_zone.get(c, []), key=lambda b: (round(b[1] * 1e5), round(b[0] * 1e5)))
        counts.append(len(bs))
        for cat in CATEGORIES:
            zone_jobs[cat].append(sum(b[4].get(cat, 0.0) for b in bs))
        totals = [sum(b[4].values()) for b in bs]
        b_jobs += largest_remainder(totals, sum(totals))
        b_res += largest_remainder([b[2] for b in bs], sum(b[2] for b in bs))
        b_cat += [CATEGORIES.index(max(b[4], key=b[4].get)) if b[4] else 0 for b in bs]
        b_lon += [round(b[0] * 1e5) for b in bs]
        b_lat += [round(b[1] * 1e5) for b in bs]
    res_by_zone = defaultdict(float)
    dwell_by_zone = defaultdict(float)
    for c, bs in by_zone.items():
        res_by_zone[c] = sum(b[2] for b in bs)
        dwell_by_zone[c] = sum(b[3] for b in bs)

    out = {
        "hex": {"acrossM": HEX_ACROSS_M, "kx": KX, "ky": KY,
                "note": "pointy-top axial (q, r) on x = lon*kx, y = lat*ky"},
        "categories": CATEGORIES,
        "q": [q for q, _ in keys],
        "r": [r for _, r in keys],
        "lon": [round(x / KX, 5) for x, _ in centres],
        "lat": [round(y / KY, 5) for _, y in centres],
        "residents": [round(res_by_zone[c]) for c in keys],
        "dwellings": [round(dwell_by_zone[c]) for c in keys],
        "jobs": {cat: [round(v) for v in vals] for cat, vals in zone_jobs.items()},
        "buildings": counts,
    }
    out["jobsTotal"] = [sum(out["jobs"][cat][i] for cat in CATEGORIES) for i in range(len(keys))]

    print("demographics...")
    paths = {"nbhd2021": open_data("nbhd-2021.xlsx", refresh), "nbhd2016": open_data("nbhd-2016.csv", refresh),
             "nbhd2021_geo": open_data("neighbourhoods.geojson", refresh),
             "nbhd2016_geo": open_data("neighbourhoods-140.geojson", refresh)}
    homes = [(c, b[0], b[1], b[2]) for c, bs in by_zone.items() for b in bs if b[2] > 0]
    fields, nbhd, names, summary = zone_demographics(
        paths, keys, [(x / KX, y / KY) for x, y in centres], homes)
    out["people"] = {"note": "per mille; ages and low income 2021, employment and commute mode 2016", **fields}
    out["neighbourhood"] = nbhd
    out["neighbourhoods"] = names
    print(f"  {summary}")

    print("destinations...")
    places = overpass(DESTINATIONS_QUERY.format(rel=TORONTO_RELATION), "destinations.json", refresh)
    school_age = sum(r * (fields["school"][i] + 0.6 * fields["age15_19"][i]) / 1000
                     for i, r in enumerate(out["residents"]))
    campuses = campus_outlines(overpass(CAMPUS_QUERY.format(rel=TORONTO_RELATION), "campuses.json", refresh))
    attract, named, summary = build_destinations([raw, places], blds, to_xy, hex_of, school_age, campuses)
    out["attract"] = {"note": "relative weight per purpose; school and campus are seats",
                      **{p: [round(attract[p].get(c, 0.0)) for c in keys] for p in DEST_PURPOSES}}
    write_json("destinations.json", {"fields": ["name", "kind", "purpose", "weight", "lon", "lat"], "places": named})
    print(f"  {summary}")
    write_json("zones.json", out)

    # Buildings, in zone order (zones.json "buildings" says how many each zone has). Positions are deltas from the
    # previous building in 1e-5 degrees; jobs are listed only for buildings that have any.
    def deltas(v):
        return [v[0]] + [b - a for a, b in zip(v, v[1:])]
    work = [i for i, j in enumerate(b_jobs) if j > 0]
    write_json("buildings.json", {
        "note": "zone order; lon/lat are running deltas in 1e-5 degrees; work lists building indices as deltas",
        "categories": CATEGORIES,
        "lon": deltas(b_lon),
        "lat": deltas(b_lat),
        "residents": b_res,
        "work": deltas(work) if work else [],
        "jobs": [b_jobs[i] for i in work],
        "cat": [b_cat[i] for i in work],
    })
    print(f"  {len(keys)} zones, {len(b_res):,} occupied buildings ({len(work):,} with jobs): "
          f"{sum(b_res):,} residents, {sum(b_jobs):,} jobs")


def write_json(name, data):
    (OUT / name).write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def report_sizes():
    total = 0
    for f in sorted(OUT.iterdir()):
        total += f.stat().st_size
        print(f"  {f.name}: {f.stat().st_size / 1024:.0f} KB")
    print(f"  city pack: {total / 1048576:.1f} MB")


def build_rail(refresh, rings):

    print("rail lines...")
    gtfs = load_gtfs_digest()
    print("track network...")
    graph = load_track_graph(refresh)
    lines = build_lines(gtfs, graph, refresh)
    shortened = {}
    for line in lines:
        if line["id"] in UNION_LINES:
            paths, short = terminate_at(line["paths"], UNION_TERMINAL, graph, line["name"])
            line["paths"] = [[rnd(c) for c in p] for p in paths]
            if short:
                shortened[line["id"]] = short
    by_id = {l["id"]: l for l in lines}
    refs = [p for l in lines if l["id"] in UNION_LINES and l["id"] not in shortened for p in l["paths"]]
    for line in lines:
        for i in shortened.get(line["id"], []):
            own = UNION_FOLLOW.get(line["id"])
            line["paths"][i] = follow_reference(line["paths"][i], UNION_TERMINAL,
                                                by_id[own]["paths"] if own else refs)
    print(f"  union: {sorted(shortened)} follow the main corridor in")
    print("stations...")
    stations = build_stations(gtfs, lines, rings)
    print("corridors...")
    build_corridors(lines, stations, CORRIDOR_ORDER,
                    terminals=[{"point": UNION_TERMINAL, "station": "Union", "lines": UNION_LINES, "radius": 2500, "match": 150}])
    for line in lines:
        del line["_stops"]
    print("stops...")
    streets = json.loads((OUT / "streets.json").read_text(encoding="utf-8"))
    city = [[to_xy(*c) for c in r] for r in rings]
    inside = lambda lon, lat: any(point_in_ring(to_xy(lon, lat), r) for r in city)
    extra_stops = build_line_stops(lines, stations, streets, to_xy, inside)
    print(f"  {sum(len(v['stops']) for l in lines for v in l['services'])} stops on lines; {len(extra_stops)} generated "
          f"({sum(1 for s in extra_stops if s['outside'])} beyond the city)")
    rail = {
        "generated": time.strftime("%Y-%m-%d"),
        "sources": "OpenStreetMap contributors (ODbL); TTC, Metrolinx and UP Express GTFS",
        "lines": lines,
        "stations": stations,
        "stops": extra_stops,
    }
    write_json("rail.json", rail)
    print(f"  {len(lines)} lines, {len(stations)} stations "
          f"({sum(1 for s in stations if len(s['lines']) > 1)} interchanges)")


if __name__ == "__main__":
    main()
