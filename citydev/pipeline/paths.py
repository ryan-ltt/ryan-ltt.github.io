"""Footpaths for walking on the street network (SPEC §12.5 M7 stage 3).

Walkers use the streets (their sidewalks: every street but motorways) and the trails in streets.json, and these:
OSM footways, paths, pedestrian streets and steps that streets.json doesn't have. Sidewalks and crossings are left
out (the street they run beside stands for them), and so are paths open to bikes (streets.json has them as trails).

Each path joins the street graph where it shares a point with a street (an OSM node at the same place), or, where
one of its ends stops short of the street (as most do: they meet a sidewalk, which is left out), by a short link
to the nearest point of the nearest street within LINK_M: to that edge's node if the point is at one, else to a
point on the edge with links along it to both its nodes (so no street edge is split or renumbered).

Output (`paths.json`), columnar like streets.json:
  nodes: flat [lon, lat, ...] in 1e-5 degrees, the paths' own points (street nodes are not repeated)
  edges: a, b (a node: below the street count, a street node; else the street count + an index into nodes),
         len (m), kind (index into KINDS), geom (interior points as deltas in 1e-5 degrees, as streets.json)
  streets: the street node count it was built against (a check: it must match streets.json)
"""

import math
from collections import defaultdict

KINDS = ["footway", "path", "pedestrian", "steps", "link", "street"]  # link: path end to street; street: along it
LINK_M = 40  # a path end this close to a street is joined to it
SAME_M = 3  # a path point this close to a street node is that node
GRID_M = 100

QUERY = """
[out:json][timeout:600];
area(3600{rel})->.city;
(
  way["highway"~"^(footway|path|pedestrian|steps)$"]["footway"!~"^(sidewalk|crossing|traffic_island)$"]
     ["access"!~"^(private|no)$"]["bicycle"!~"^(designated|yes)$"](area.city);
);
out body geom;
"""


def build_paths(raw, streets, to_xy):
    """raw: Overpass JSON (out body geom); streets: streets.json as built. Returns paths.json and a summary."""
    S = streets["nodes"]
    NS = len(S) // 2
    sxy = [to_xy(S[2 * i] / 1e5, S[2 * i + 1] / 1e5) for i in range(NS)]
    grid = defaultdict(list)
    for i, (x, y) in enumerate(sxy):
        grid[(int(x // GRID_M), int(y // GRID_M))].append(i)
    E = streets["edges"]
    walk_cls = {i for i, c in enumerate(streets["classes"]) if c != "motorway"}

    def street_node_at(x, y, within):
        best, bd = -1, within
        gx, gy = int(x // GRID_M), int(y // GRID_M)
        for i in range(gx - 1, gx + 2):
            for j in range(gy - 1, gy + 2):
                for n in grid.get((i, j), ()):
                    d = math.dist((x, y), sxy[n])
                    if d < bd:
                        best, bd = n, d
        return best, bd

    # Street edges (walkable) by grid cell of their points, for the nearest point of a street.
    egrid = defaultdict(set)
    epts = []
    for k in range(len(E["a"])):
        pts = [sxy[E["a"][k]]]
        x, y = S[2 * E["a"][k]], S[2 * E["a"][k] + 1]
        g = streets["geom"][k]
        for j in range(0, len(g), 2):
            x += g[j]
            y += g[j + 1]
            pts.append(to_xy(x / 1e5, y / 1e5))
        pts.append(sxy[E["b"][k]])
        epts.append(pts)
        if E["cls"][k] not in walk_cls:
            continue
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            steps = max(1, int(math.dist((x0, y0), (x1, y1)) // (GRID_M / 2)))
            for s in range(steps + 1):
                f = s / steps
                egrid[(int((x0 + (x1 - x0) * f) // GRID_M), int((y0 + (y1 - y0) * f) // GRID_M))].add(k)

    def nearest_on_street(x, y):
        """(edge, metres along it from a, distance) of the nearest walkable street point within LINK_M, or None."""
        best = None
        gx, gy = int(x // GRID_M), int(y // GRID_M)
        seen = set()
        for i in range(gx - 1, gx + 2):
            for j in range(gy - 1, gy + 2):
                for k in egrid.get((i, j), ()):
                    if k in seen:
                        continue
                    seen.add(k)
                    along = 0.0
                    pts = epts[k]
                    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                        L = math.dist((x0, y0), (x1, y1))
                        t = 0.0 if L == 0 else max(0.0, min(1.0, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / (L * L)))
                        px, py = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
                        d = math.dist((x, y), (px, py))
                        if d <= LINK_M and (best is None or d < best[2]):
                            best = (k, along + t * L, d, (px, py))
                        along += L
        return best

    ways = [w for w in raw["elements"] if w["type"] == "way" and w.get("geometry")]
    uses = defaultdict(int)
    for w in ways:
        for i, n in enumerate(w["nodes"]):
            uses[n] += 2 if i in (0, len(w["nodes"]) - 1) else 1
    coord = {}
    for w in ways:
        for n, g in zip(w["nodes"], w["geometry"]):
            coord[n] = (g["lon"], g["lat"])

    nodes = []
    own = {}  # OSM node -> graph node (a street node, or NS + an index into nodes)

    def gnode(n):
        if n not in own:
            x, y = to_xy(*coord[n])
            s, _ = street_node_at(x, y, SAME_M)
            if s >= 0:
                own[n] = s
            else:
                own[n] = NS + len(nodes) // 2
                lon, lat = coord[n]
                nodes.extend([round(lon * 1e5), round(lat * 1e5)])
        return own[n]

    raw_edges = []  # [a, b, metres, kind, interior points (lon, lat)]

    def add(a, b, length, kind, pts=()):
        raw_edges.append([a, b, length, KINDS.index(kind), list(pts)])

    def at_street(n):
        return street_node_at(*to_xy(*coord[n]), SAME_M)[0] >= 0

    for w in ways:
        hw = w["tags"].get("highway")
        kind = hw if hw in KINDS else "path"
        ns = w["nodes"]
        start = 0
        for i in range(1, len(ns)):
            if i == len(ns) - 1 or uses[ns[i]] > 1 or at_street(ns[i]):  # (a path crossing a street meets it there)
                seg = ns[start:i + 1]
                pts = [coord[n] for n in seg]
                length = sum(math.dist(to_xy(*p), to_xy(*q)) for p, q in zip(pts, pts[1:]))
                if length > 0.5:
                    add(gnode(seg[0]), gnode(seg[-1]), length, kind, pts[1:-1])
                start = i

    # Ends left hanging (used once, not on a street): joined to the nearest street within LINK_M.
    deg = defaultdict(int)
    for e in raw_edges:
        deg[e[0]] += 1
        deg[e[1]] += 1
    links = 0
    for n, g in list(own.items()):
        if g < NS or deg[g] != 1:
            continue
        x, y = to_xy(*coord[n])
        hit = nearest_on_street(x, y)
        if not hit:
            continue
        k, along, d, (px, py) = hit
        L = E["len"][k]
        if along < SAME_M or L - along < SAME_M:
            add(g, E["a"][k] if along < SAME_M else E["b"][k], d, "link")
        else:
            lon, lat = coord[n]
            # The point on the street, as a node of the paths, joined along the street to both its nodes.
            p = NS + len(nodes) // 2
            fx, fy = to_xy(lon, lat)
            plon = lon + (px - fx) / (to_xy(lon + 1e-4, lat)[0] - fx) * 1e-4
            plat = lat + (py - fy) / (to_xy(lon, lat + 1e-4)[1] - fy) * 1e-4
            nodes.extend([round(plon * 1e5), round(plat * 1e5)])
            add(g, p, d, "link")
            add(p, E["a"][k], along, "street")
            add(p, E["b"][k], max(0.5, L - along), "street")
        links += 1

    # Merge away nodes of the paths' own where just two edges meet (ways joined end to end), keeping the shape.
    def pt(n):
        return (S[2 * n] / 1e5, S[2 * n + 1] / 1e5) if n < NS else (nodes[2 * (n - NS)] / 1e5, nodes[2 * (n - NS) + 1] / 1e5)

    at = defaultdict(list)
    for i, e in enumerate(raw_edges):
        at[e[0]].append(i)
        at[e[1]].append(i)
    dead = set()
    for n, es in list(at.items()):
        es = [i for i in es if i not in dead]
        if n < NS or len(es) != 2 or es[0] == es[1]:
            continue
        e, f = raw_edges[es[0]], raw_edges[es[1]]
        flat = {KINDS.index(k) for k in ("footway", "path", "pedestrian", "link")}  # walked at the same pace
        if e[3] != f[3] and not (e[3] in flat and f[3] in flat):
            continue
        kind = f[3] if e[3] == KINDS.index("link") else e[3]
        pe = e[4] if e[1] == n else e[4][::-1]  # e ends at n
        x = e[0] if e[1] == n else e[1]
        pf = f[4] if f[0] == n else f[4][::-1]  # f starts at n
        y = f[1] if f[0] == n else f[0]
        if x == y:
            continue
        e[:] = [x, y, e[2] + f[2], kind, pe + [pt(n)] + pf]
        dead.add(es[1])
        at[y] = [es[0] if i == es[1] else i for i in at[y]]
    raw_edges = [e for i, e in enumerate(raw_edges) if i not in dead]

    # Renumber the nodes still used, and write columns.
    used = sorted({n for e in raw_edges for n in e[:2] if n >= NS})
    renum = {n: NS + i for i, n in enumerate(used)}
    out_nodes = []
    for n in used:
        out_nodes.extend(nodes[2 * (n - NS):2 * (n - NS) + 2])
    edges = {"a": [], "b": [], "len": [], "kind": []}
    geom = []
    for a, b, length, kind, pts in raw_edges:
        edges["a"].append(renum.get(a, a))
        edges["b"].append(renum.get(b, b))
        edges["len"].append(round(length, 1))
        edges["kind"].append(kind)
        g = []
        px, py = (S[2 * a], S[2 * a + 1]) if a < NS else (nodes[2 * (a - NS)], nodes[2 * (a - NS) + 1])
        for lon, lat in pts:
            x, y = round(lon * 1e5), round(lat * 1e5)
            g.extend([x - px, y - py])
            px, py = x, y
        geom.append(g)
    nodes = out_nodes

    out = {"streets": NS, "kinds": KINDS, "nodes": nodes, "edges": edges, "geom": geom}
    km = defaultdict(float)
    for kd, ln in zip(edges["kind"], edges["len"]):
        km[KINDS[kd]] += ln / 1000
    summary = (f"{len(ways)} ways, {len(edges['a'])} edges, {len(nodes) // 2} nodes of their own, {links} ends joined to a street; "
               + ", ".join(f"{k} {v:.0f} km" for k, v in sorted(km.items(), key=lambda x: -x[1])))
    return out, summary
