"""Streetcar and LRT track at street level, for drawing the streets lane by lane (js/map/lanes.js, SPEC §12.5).

From the OSM track already cached for the rail lines (track_network.json): every railway=tram and light_rail way
that is not underground (tunnels, negative layers and levels left out). OSM maps each track of a double track as its
own way, so the track is drawn where it really runs: in the street's middle lanes, or in a reserved median.

Platforms: at each stop of a streetcar or LRT line (rail.json), each surface track passing within STOP_M gets a
platform beside it, on the side away from the other track of the pair. A streetcar stop gets one only where its track
runs in a reserved right-of-way (more than ROW_M from every street's centre line: Spadina, St Clair, Queens Quay);
elsewhere riders board from the curb. Track without a line has none, and a platform never lies across a street: one
that would is moved to the near side of the crossing, as a car arrives there (else the far side).

Lines on the track: each track way takes the line of its mode (rail.json) whose route runs along it, so up close a
line's colour is drawn along its real tracks, both of a double track, instead of the schematic route. Underground
track is kept for that alone (under: 1), so a line stays drawn through its tunnels. A line is "covered" when nearly
all of its route runs along track that took it: only those lines hand over to their tracks up close.

Output (`streettrack.json`): tracks [{kind: 0 streetcar, 1 LRT, c: [lon, lat, ...] in 1e-5 degrees, under (0/1),
lines (ids it carries), colour (the first's)}], platforms [{kind, c, side: 1 right of the line's direction, -1 left}], covered [line ids].
"""

import math
from collections import defaultdict

STOP_M = 20
ROW_M = 4.5
PLATFORM_M = {0: 40, 1: 60}
CROSS_M = 11  # a platform ends this far from the middle of a crossing street
GRID = 100


def underground(tags):
    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return 0
    return tags.get("tunnel") == "yes" or num(tags.get("layer")) < 0 or num(tags.get("level")) < 0


def nearest_on(pts, p):
    """(distance, metres along, segment index, unit direction) of the point of a polyline nearest p."""
    best = None
    along = 0.0
    for i, (a, b) in enumerate(zip(pts, pts[1:])):
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy)
        if L == 0:
            continue
        t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L)))
        d = math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
        if best is None or d < best[0]:
            best = (d, along + t * L, i, (dx / L, dy / L))
        along += L
    return best


def cut(pts, s0, s1):
    """The piece of a polyline from s0 to s1 metres along it."""
    out = [point_at(pts, s0)]
    along = 0.0
    for a, b in zip(pts, pts[1:]):
        along += math.dist(a, b)
        if s0 < along < s1:
            out.append(b)
    out.append(point_at(pts, s1))
    return out


def point_at(pts, s):
    along = 0.0
    for a, b in zip(pts, pts[1:]):
        L = math.dist(a, b)
        if L and along + L >= s:
            f = max(0.0, (s - along) / L)
            return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)
        along += L
    return pts[-1]


def build_street_track(raw, rail, streets, to_xy, from_xy):
    tracks = []
    under = []
    for el in raw["elements"]:
        tags = el.get("tags", {})
        kind = {"tram": 0, "light_rail": 1}.get(tags.get("railway"))
        if kind is None or not el.get("geometry"):
            continue
        (under if underground(tags) else tracks).append((kind, [to_xy(g["lon"], g["lat"]) for g in el["geometry"]]))

    # Street centre lines in a grid, for the right-of-way test.
    E = streets["edges"]
    n = streets["nodes"]
    trail = streets["classes"].index("trail")
    grid = defaultdict(list)
    for k in range(len(E["a"])):
        if E["cls"][k] == trail:
            continue
        x, y = n[2 * E["a"][k]], n[2 * E["a"][k] + 1]
        pts = [to_xy(x / 1e5, y / 1e5)]
        g = streets["geom"][k]
        for j in range(0, len(g), 2):
            x += g[j]
            y += g[j + 1]
            pts.append(to_xy(x / 1e5, y / 1e5))
        pts.append(to_xy(n[2 * E["b"][k]] / 1e5, n[2 * E["b"][k] + 1] / 1e5))
        for a, b in zip(pts, pts[1:]):
            for gx in range(int(min(a[0], b[0]) // GRID), int(max(a[0], b[0]) // GRID) + 1):
                for gy in range(int(min(a[1], b[1]) // GRID), int(max(a[1], b[1]) // GRID) + 1):
                    grid[(gx, gy)].append((a, b))

    def street_dist(p):
        best = 1e9
        for gx in (int(p[0] // GRID) - 1, int(p[0] // GRID), int(p[0] // GRID) + 1):
            for gy in (int(p[1] // GRID) - 1, int(p[1] // GRID), int(p[1] // GRID) + 1):
                for a, b in grid.get((gx, gy), ()):
                    best = min(best, nearest_on([a, b], p)[0] if a != b else math.dist(a, p))
        return best

    stops = []
    lrt_lines = {l["id"] for l in rail["lines"] if l["mode"] == "lrt"}
    for s in rail["stations"]:
        if set(s.get("lines", [])) & lrt_lines:
            marks = [m for m in s.get("markers", []) if m.get("mode") == "lrt"] or [s]  # (markers sit on the line)
            for m in marks:
                stops.append((1, to_xy(m["lon"], m["lat"])))
    for s in rail["stops"]:
        if not s.get("outside"):
            stops.append((0, to_xy(s["lon"], s["lat"])))

    def crossings(pts, s0, s1):
        """Where streets cross a track between s0 and s1 metres along it."""
        found = []
        s = s0
        while s <= s1:
            q, r = point_at(pts, s), point_at(pts, s + 2)
            L = math.dist(q, r)
            if L > 0:
                for a, b in grid.get((int(q[0] // GRID), int(q[1] // GRID)), ()):
                    D = math.dist(a, b)
                    if D < 1 or nearest_on([a, b], q)[0] > 4:
                        continue
                    if abs((b[0] - a[0]) * (r[0] - q[0]) + (b[1] - a[1]) * (r[1] - q[1])) / (D * L) < 0.8:
                        found.append(s)
                        break
            s += 2
        return found

    ends = defaultdict(list)
    for t, (tk, pts) in enumerate(tracks):
        for e in (0, -1):
            ends[(tk, round(pts[e][0], 1), round(pts[e][1], 1))].append((t, e))

    def carried_on(t, more=90):
        """A track way and those it carries on into, straight on: (points, metres added before it)."""
        kind, pts = tracks[t]
        pts = list(pts)
        before = 0.0
        for back in (False, True):
            if back:
                pts.reverse()
            used, added = {t}, 0.0
            while added < more:
                u = (pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1])
                best = None
                for o, e in ends[(kind, round(pts[-1][0], 1), round(pts[-1][1], 1))]:
                    if o in used:
                        continue
                    q = tracks[o][1] if e == 0 else tracks[o][1][::-1]
                    v = (q[1][0] - q[0][0], q[1][1] - q[0][1])
                    dot = (u[0] * v[0] + u[1] * v[1]) / ((math.hypot(*u) * math.hypot(*v)) or 1)
                    score = dot + (1 if lines_on[o] else 0)
                    if dot > 0.9 and (best is None or score > best[0]):
                        best = (score, o, q)
                if best is None:
                    break
                used.add(best[1])
                L = sum(math.dist(a, b) for a, b in zip(best[2], best[2][1:]))
                pts += best[2][1:]
                added += L
            if back:
                pts.reverse()
                before = added
        return pts, before

    def place(pts, s, way, half):
        """(from, to) metres of a platform for a stop at s, for a car going `way` (1 along the track, -1 against)."""
        total = sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
        cs = crossings(pts, max(0.0, s - 4 * half), min(total, s + 4 * half))
        clear = lambda a, b: a >= 0 and b <= total and all(c < a - CROSS_M + 1 or c > b + CROSS_M - 1 for c in cs)
        hit = [c for c in cs if s - half - CROSS_M < c < s + half + CROSS_M]
        if not hit:
            return max(0.0, s - half), min(total, s + half)
        lo, hi = min(hit) - CROSS_M, max(hit) + CROSS_M
        sides = [(lo - 2 * L, lo) if (way > 0) == near else (hi, hi + 2 * L) for L in (half, 0.7 * half) for near in (True, False)]
        return next((x for x in sides if clear(*x)), None)

    lines_on, covered = match_lines(tracks + under, rail, to_xy)
    platforms = []
    for kind, p in stops:
        near = []
        for t, (tk, pts) in enumerate(tracks):
            if tk != kind or not lines_on[t]:
                continue
            hit = nearest_on(pts, p)
            if hit and hit[0] <= STOP_M:
                near.append((t, hit))
        for t, (d, s, i, u) in near:
            pts = tracks[t][1]
            q = point_at(pts, s)
            side = 1
            for o, _ in near:
                if o == t:
                    continue
                ox, oy = nearest_point(tracks[o][1], q)
                if 2 < math.dist((ox, oy), q) < 8:
                    cross = u[0] * (oy - q[1]) - u[1] * (ox - q[0])
                    side = 1 if cross > 0 else -1  # (the other track on the left: the platform on the right)
                    break
            whole, before = carried_on(t)
            at = place(whole, s + before, side, PLATFORM_M[kind] / 2)
            piece = at and cut(whole, *at)
            if piece and len(piece) >= 2:
                m = point_at(piece, (at[1] - at[0]) / 2)
                if kind == 0 and street_dist(m) <= ROW_M:
                    continue
                if not any(k == kind and math.dist(m, point_at(o, sum(math.dist(a, b) for a, b in zip(o, o[1:])) / 2)) < 3 for k, o, _ in platforms[-6:]):
                    platforms.append((kind, piece, side))

    q = lambda v: round(v * 1e5, 1)  # (to 10 cm: whole units make a curve zigzag)

    def flat(pts):
        out = []
        for x, y in pts:
            lon, lat = from_xy(x, y)
            out += [q(lon), q(lat)]
        return out

    out = {
        "tracks": [{"kind": k, "c": flat(pts), "under": 1 if i >= len(tracks) else 0,
                    "lines": lines_on[i][0] if lines_on[i] else [], "colour": lines_on[i][1] if lines_on[i] else None}
                   for i, (k, pts) in enumerate(tracks + under)],
        "covered": covered,
        "platforms": [{"kind": k, "c": flat(pts), "side": side} for k, pts, side in platforms],
    }
    summary = (f"{sum(1 for k, _ in tracks if k == 0)} streetcar and {sum(1 for k, _ in tracks if k == 1)} LRT track "
               f"ways at street level, {len(under)} underground; {len(platforms)} platforms; "
               f"{sum(1 for x in lines_on if x)} ways carry a line; covered: {', '.join(covered)}")
    return out, summary


LINE_M = 25  # a track this close to a line's route, running along it, carries the line
SAMPLE_M = 20


def samples(pts, step=SAMPLE_M):
    out = []
    for a, b in zip(pts, pts[1:]):
        L = math.dist(a, b)
        for i in range(max(1, int(L // step))):
            f = (i + 0.5) / max(1, int(L // step))
            out.append(((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f), ((b[0] - a[0]) / (L or 1), (b[1] - a[1]) / (L or 1))))
    return out


def match_lines(tracks, rail, to_xy):
    """Per track, (line id, colour) of the line of its mode running along it, or None; and the lines covered."""
    mode = {0: "streetcar", 1: "lrt"}
    grid = defaultdict(list)
    routes = {}
    for line in rail["lines"]:
        if line["mode"] not in mode.values():
            continue
        paths = [[to_xy(*c) for c in path] for path in line.get("paths", [])]
        routes[line["id"]] = (line, paths)
        for path in paths:
            for a, b in zip(path, path[1:]):
                L = math.dist(a, b)
                if not L:
                    continue
                u = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
                for gx in range(int(min(a[0], b[0]) // GRID) - 1, int(max(a[0], b[0]) // GRID) + 2):
                    for gy in range(int(min(a[1], b[1]) // GRID) - 1, int(max(a[1], b[1]) // GRID) + 2):
                        grid[(gx, gy)].append((line["id"], line["mode"], a, b, u))
    out = []
    for kind, pts in tracks:
        votes = defaultdict(int)  # (streetcar routes share track: every route along it counts)
        ss = samples(pts)
        for p, d in ss:
            near = set()
            for lid, m, a, b, u in grid.get((int(p[0] // GRID), int(p[1] // GRID)), ()):
                if m == mode[kind] and abs(u[0] * d[0] + u[1] * d[1]) >= 0.9 and nearest_on([a, b], p)[0] <= LINE_M:
                    near.add(lid)
            for lid in near:
                votes[lid] += 1
        ids = sorted((l for l, v in votes.items() if v >= 0.8 * len(ss)), key=lambda l: (-votes[l], l))
        out.append((ids, routes[ids[0]][0]["colour"]) if ids else None)
    # Covered: nearly all of a line's route lies along track that took it.
    tgrid = defaultdict(list)
    for (kind, pts), on in zip(tracks, out):
        if not on:
            continue
        for a, b in zip(pts, pts[1:]):
            for gx in range(int(min(a[0], b[0]) // GRID) - 1, int(max(a[0], b[0]) // GRID) + 2):
                for gy in range(int(min(a[1], b[1]) // GRID) - 1, int(max(a[1], b[1]) // GRID) + 2):
                    tgrid[(gx, gy)].append((on[0], a, b))  # (on[0]: the lines it carries)
    covered = []
    for lid, (line, paths) in routes.items():
        ss = [p for path in paths for p, _ in samples(path, 50)]
        near = sum(1 for p in ss if any(lid in l and nearest_on([a, b], p)[0] <= LINE_M
                                         for l, a, b in tgrid.get((int(p[0] // GRID), int(p[1] // GRID)), ())))
        if ss and near >= 0.9 * len(ss):
            covered.append(lid)
    return out, covered


def nearest_point(pts, p):
    best = None
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        L2 = dx * dx + dy * dy
        t = 0 if L2 == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2))
        c = (a[0] + t * dx, a[1] + t * dy)
        d = math.dist(c, p)
        if best is None or d < best[0]:
            best = (d, c)
    return best[1]
