"""Stops along each line, in order, with their distance along the track (SPEC §5.3, §5.4): what routing and the
running trains need.

- Subway, LRT, GO and UP: the line's stations, projected onto its track. A line whose track carries on out of
  the city (GO, UP, Line 1 past Steeles) gets an extra stop where it leaves, "Beyond the city", where
  in-commuters by rail get on.
- Streetcars: the data has no streetcar stops yet, so they are generated: every rapid-transit station the route
  passes (for transfers), then cross streets about every STREETCAR_SPACING_M, named after the cross street.
  Stops of different routes at the same corner are shared. These approximate the real TTC stops.

Output on each line: "services", the paths trains actually run (pieces that chain end to start are joined; a
path that comes back near its start is a loop, run one way only), each {path, loop, stops: [[stop id, metres
along the path]]}. Generated stops go in the top-level "stops" list of rail.json ({id, name, lon, lat, outside}).
"""

import math
from collections import defaultdict

from shapely.geometry import LineString, Point

STATION_NEAR_M = 200  # a station this close to the track is on the line
STREETCAR_STATION_M = 200  # a streetcar passing this close to a station stops there
CHAIN_M = 60  # path pieces whose ends are this close are one service
LOOP_M = 2000  # a path whose ends are this close is a round trip, run one way
STREETCAR_SPACING_M = 250
CROSSING_NEAR_M = 15
END_GAP_M = 400  # track carrying on this far past the last stop gets a "Beyond the city" stop
SHARED_STOP_M = 40
ROAD_CLASSES = ("primary", "secondary", "tertiary", "unclassified", "residential")


def build_line_stops(lines, stations, streets, to_xy, inside_city):
    """Adds "stops" to each line; returns the generated stops."""
    extra = []
    corner = []  # (x, y, name, id) of shared streetcar stops

    def station_xy(st, line_id):
        for m in st.get("markers", []):
            if line_id in m["lines"]:
                return to_xy(m["lon"], m["lat"])
        return to_xy(st["lon"], st["lat"])

    crossings = street_crossings(streets, to_xy)
    for line in lines:
        line["services"] = []
        for k, (path, loop) in enumerate(services(line["paths"], to_xy)):
            track = LineString([to_xy(*c) for c in path])
            stops = []
            if line["mode"] != "streetcar":
                for st in stations:
                    if line["id"] in st["lines"]:
                        p = Point(station_xy(st, line["id"]))
                        if track.distance(p) < STATION_NEAR_M:
                            stops.append([st["id"], track.project(p)])
                stops.sort(key=lambda s: s[1])
                for end, d in ((0, 0.0), (1, track.length)):
                    near = abs(stops[0][1] - d) if end == 0 and stops else abs(stops[-1][1] - d) if stops else 1e9
                    lon, lat = path[0] if end == 0 else path[-1]
                    if near > END_GAP_M and not inside_city(lon, lat):
                        sid = f"{line['id']}:out{k}{end}"
                        extra.append({"id": sid, "name": "Beyond the city", "lon": lon, "lat": lat, "outside": True})
                        stops.insert(0 if end == 0 else len(stops), [sid, d])
            else:
                kept = []
                for st in stations:
                    p = Point(to_xy(st["lon"], st["lat"]))
                    if track.distance(p) < STREETCAR_STATION_M:
                        kept.append([st["id"], track.project(p)])
                cands = []
                for x, y in crossings.near(track):
                    p = Point(x, y)
                    if track.distance(p) < CROSSING_NEAR_M:
                        across = crossing_road(track, p, crossings.dirs[(x, y)])
                        if across:
                            cands.append((across[1], track.project(p), x, y, across[0]))
                for rank, d, x, y, name in sorted(cands):
                    if all(abs(d - kd) >= STREETCAR_SPACING_M for _, kd in kept):
                        kept.append([shared_stop(corner, extra, x, y, name, to_xy), d])
                for d in (0.0, track.length):  # route ends (loops)
                    if all(abs(d - kd) >= STREETCAR_SPACING_M * 0.8 for _, kd in kept):
                        x, y = track.interpolate(d).coords[0]
                        kept.append([shared_stop(corner, extra, x, y, "End of the line", to_xy), d])
                stops = sorted(kept, key=lambda s: s[1])
            line["services"].append({"path": path, "loop": loop, "stops": [[sid, round(d)] for sid, d in stops]})
    return extra


def services(paths, to_xy):
    """[(path, loop)]: chained pieces joined, round trips flagged."""
    dist = lambda a, b: math.dist(to_xy(*a), to_xy(*b))
    pieces = [list(p) for p in paths]
    joined = True
    while joined and len(pieces) > 1:
        joined = False
        for i in range(len(pieces)):
            for j in range(len(pieces)):
                if i == j:
                    continue
                a, b = pieces[i], pieces[j]
                for bb in (b, b[::-1]):
                    if dist(a[-1], bb[0]) < CHAIN_M:
                        pieces[i] = a + bb[1:]
                        del pieces[j]
                        joined = True
                        break
                if joined:
                    break
            if joined:
                break
    out = []
    for p in pieces:
        length = sum(dist(a, b) for a, b in zip(p, p[1:]))
        out.append((p, dist(p[0], p[-1]) < LOOP_M))
    return out


def shared_stop(corner, extra, x, y, name, to_xy):
    for cx, cy, cname, cid in corner:
        if math.hypot(cx - x, cy - y) < SHARED_STOP_M and cname == name:
            return cid
    sid = f"SC{len(corner):03d}"
    corner.append((x, y, name, sid))
    kx, ky = to_xy(1, 1)
    extra.append({"id": sid, "name": name, "lon": round(x / kx, 5), "lat": round(y / ky, 5), "outside": False})
    return sid


class Crossings:
    def __init__(self):
        self.grid = defaultdict(list)
        self.dirs = defaultdict(list)

    def near(self, track):
        x0, y0, x1, y1 = track.bounds
        seen = set()
        for gx in range(int(x0 // 100) - 1, int(x1 // 100) + 2):
            for gy in range(int(y0 // 100) - 1, int(y1 // 100) + 2):
                for c in self.grid.get((gx, gy), ()):
                    if c not in seen:
                        seen.add(c)
                        yield c


def street_crossings(streets, to_xy):
    """Intersections of named roads, with the direction, name and rank of each named road leaving them."""
    N, E = streets["nodes"], streets["edges"]
    cls = streets["classes"]
    xy = lambda i: to_xy(N[2 * i] / 1e5, N[2 * i + 1] / 1e5)
    out = Crossings()
    for k in range(len(E["a"])):
        c = cls[E["cls"][k]]
        if c not in ROAD_CLASSES or not E["name"][k]:
            continue
        name = streets["names"][E["name"][k]]
        a, b = E["a"][k], E["b"][k]
        for n, m in ((a, b), (b, a)):
            p, q = xy(n), xy(m)
            d = math.hypot(q[0] - p[0], q[1] - p[1])
            if d < 1:
                continue
            out.dirs[p].append(((q[0] - p[0]) / d, (q[1] - p[1]) / d, name, ROAD_CLASSES.index(c)))
    for x, y in out.dirs:
        out.grid[(int(x // 100), int(y // 100))].append((x, y))
    return out


def crossing_road(track, p, dirs):
    """(name, rank) of the most important named road at p running across the track, or None."""
    d = track.project(p)
    a = track.interpolate(max(0, d - 10)).coords[0]
    b = track.interpolate(min(track.length, d + 10)).coords[0]
    tx, ty = b[0] - a[0], b[1] - a[1]
    n = math.hypot(tx, ty) or 1
    across = [(rank, name) for ux, uy, name, rank in dirs if abs((ux * tx + uy * ty) / n) < 0.5]
    if not across:
        return None
    rank, name = min(across)
    return name, rank
