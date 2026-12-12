"""Roads past the city boundary to transit hubs (feedback after M6: gateway contracts need buses that cross).

A bus route may run a few km out of the city to one of these hubs, where people coming in from outside can catch
it. Only the main roads (trunk to tertiary) in a box between the boundary and each hub are kept, as edges of the
same columnar form as streets.json; the worker joins them to the street graph for buses only (cars, walkers and
the traffic sim keep to streets.json). An edge is kept if any of it lies outside the city, cut where it meets any
node of the city's street graph (where streets-bike.json's raw ways meet or end), so the two join there.

Output (`outside.json`): {hubs: [{name, lon, lat}], classes, names, nodes, edges, geom}, as streets.json.
"""

import math
from collections import defaultdict

from streets import CLASSES, way_attrs

# Real hubs just past the boundary (coordinates from OpenStreetMap), and the box of roads kept for each:
# (south, west, north, east).
HUBS = [
    ("City Centre Transit Terminal", -79.64692, 43.59436, (43.570, -79.665, 43.665, -79.535)),
    ("Westwood Mall Terminal", -79.64053, 43.72160, (43.690, -79.665, 43.765, -79.585)),
    ("Vaughan Metropolitan Centre", -79.52746, 43.79424, (43.775, -79.575, 43.812, -79.465)),
    ("Richmond Hill Centre Terminal", -79.42539, 43.83998, (43.790, -79.455, 43.852, -79.375)),
    ("Pickering GO", -79.08441, 43.83146, (43.785, -79.175, 43.845, -79.070)),
]

QUERY = """
[out:json][timeout:300];
(
{boxes}
);
out body geom;
"""
BOX = '  way["highway"~"^(trunk|primary|secondary|tertiary)(_link)?$"]["area"!="yes"]["access"!~"^(private|no)$"]({s},{w},{n},{e});'


def query(rel):
    return QUERY.format(rel=rel, boxes="\n".join(BOX.format(s=b[0], w=b[1], n=b[2], e=b[3]) for *_, b in HUBS))


def build_outside(raw, city_raw, to_xy, inside):
    """raw: Overpass JSON of the boxes' main roads; city_raw: the city's street ways
    (streets-bike.json); inside(lon, lat): in the city. Returns the columnar graph and a summary."""
    ways = [e for e in raw["elements"] if e["type"] == "way" and e.get("geometry")]
    uses = defaultdict(int)
    for w in ways:
        for i, n in enumerate(w["nodes"]):
            uses[n] += 2 if i in (0, len(w["nodes"]) - 1) else 1
    city_uses = defaultdict(int)
    for w in city_raw["elements"]:
        if w["type"] == "way":
            for i, n in enumerate(w["nodes"]):
                city_uses[n] += 2 if i in (0, len(w["nodes"]) - 1) else 1
    city_nodes = {n for n, k in city_uses.items() if k > 1}  # the city graph's nodes (streets.py's rule)
    for n in list(uses):
        if n in city_nodes:
            uses[n] += 2  # where it meets the city's streets: a node both graphs share
    coord = {}
    for w in ways:
        for n, g in zip(w["nodes"], w["geometry"]):
            coord[n] = (g["lon"], g["lat"])

    names, name_idx = [""], {"": 0}
    node_idx, nodes, edges = {}, [], []

    def node(n):
        if n not in node_idx:
            node_idx[n] = len(nodes)
            nodes.append(coord[n])
        return node_idx[n]

    for w in ways:
        tags = w.get("tags", {})
        cls, oneway, lanes, kmh, cap = way_attrs(tags)
        name = tags.get("name") or tags.get("ref") or ""
        ns = w["nodes"][::-1] if oneway == -1 else w["nodes"]
        start = 0
        for i in range(1, len(ns)):
            if i == len(ns) - 1 or uses[ns[i]] > 1:
                seg = ns[start:i + 1]
                pts = [coord[n] for n in seg]
                start = i
                if all(inside(*p) for p in pts):
                    continue
                length = sum(math.dist(to_xy(*p), to_xy(*q)) for p, q in zip(pts, pts[1:]))
                if length <= 0.5:
                    continue
                if name not in name_idx:
                    name_idx[name] = len(names)
                    names.append(name)
                edges.append([node(seg[0]), node(seg[-1]), length, cls, lanes, kmh, cap, 1 if oneway else 0,
                              name_idx[name], pts[1:-1]])

    q = lambda v: round(v * 1e5)
    geom = []
    for e in edges:
        prev, d = nodes[e[0]], []
        for p in e[9]:
            d += [q(p[0]) - q(prev[0]), q(p[1]) - q(prev[1])]
            prev = p
        geom.append(d)
    out = {
        "hubs": [{"name": h[0], "lon": h[1], "lat": h[2]} for h in HUBS],
        "classes": CLASSES,
        "names": names,
        "nodes": [c for lon, lat in nodes for c in (q(lon), q(lat))],
        "edges": {
            "a": [e[0] for e in edges], "b": [e[1] for e in edges], "len": [round(e[2]) for e in edges],
            "cls": [e[3] for e in edges], "lanes": [e[4] for e in edges], "kmh": [e[5] for e in edges],
            "cap": [e[6] for e in edges], "oneway": [e[7] for e in edges], "name": [e[8] for e in edges],
            "bike": [0] * len(edges),
        },
        "geom": geom,
    }
    shared = sum(1 for n in node_idx if n in city_nodes)
    km = sum(e[2] for e in edges) / 1000
    return out, f"{len(nodes)} nodes ({shared} shared with the city's streets), {len(edges)} edges, {km:.0f} km"
