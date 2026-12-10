"""Street graph for routing buses and assigning car traffic (SPEC §5.7, §10).

Drivable OSM ways inside the city become a directed graph: nodes are intersections and dead ends, edges are the
road between them with length, class, lanes per direction, free-flow speed and hourly capacity. Service roads,
driveways and parking aisles are left out; local streets are kept so every zone connects, and are marked as
connectors (the traffic sim only loads highways, arterials and collectors).

Output (`streets.json`), columnar to stay small:
  nodes:  flat [lon, lat, lon, lat, ...] as integers in 1e-5 degrees
  edges:  parallel arrays a, b (node indices), len (m), cls (index into CLASSES), lanes (per direction),
          kmh (free-flow), cap (vehicles/hour, per direction), oneway (1 = only a->b), name (index into names)
  geom:   per edge, the interior points as deltas from the previous point in 1e-5 degrees (empty if straight)
A two-way road is one edge with oneway 0; the sim makes both directions from it.
"""

import math
import re
from collections import defaultdict

CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street"]

# Per class: default lanes per direction, default free-flow km/h, capacity per lane per hour (signals included)
DEFAULTS = {
    "motorway": (3, 100, 1900),
    "trunk": (2, 80, 1400),
    "primary": (2, 50, 800),
    "secondary": (2, 50, 700),
    "tertiary": (1, 50, 650),
    "unclassified": (1, 40, 500),
    "residential": (1, 40, 450),
    "living_street": (1, 20, 300),
}
LINK_FACTOR = (0.5, 0.7)  # ramps: lanes default 1, speed and capacity reduced

QUERY = """
[out:json][timeout:600];
area(3600{rel})->.city;
way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"]
   ["area"!="yes"]["access"!~"^(private|no)$"](area.city);
out body geom;
"""


def parse_speed(v):
    if not v:
        return None
    m = re.match(r"\s*(\d+(?:\.\d+)?)\s*(mph)?", v)
    if not m:
        return None
    s = float(m.group(1))
    return round(s * 1.609) if m.group(2) else round(s)


def parse_lanes(v):
    try:
        return max(1, int(float(str(v).split(";")[0])))
    except (TypeError, ValueError):
        return None


def way_attrs(tags):
    hw = tags["highway"]
    link = hw.endswith("_link")
    cls = hw[:-5] if link else hw
    lanes_d, kmh_d, cap_lane = DEFAULTS[cls]
    oneway_tag = tags.get("oneway", "")
    oneway = 0
    if oneway_tag in ("yes", "true", "1"):
        oneway = 1
    elif oneway_tag == "-1":
        oneway = -1
    elif oneway_tag != "no" and (cls == "motorway" or link or tags.get("junction") == "roundabout"):
        oneway = 1
    total = parse_lanes(tags.get("lanes"))
    if oneway:
        lanes = total or (1 if link else lanes_d)
    else:
        fwd, bwd = parse_lanes(tags.get("lanes:forward")), parse_lanes(tags.get("lanes:backward"))
        lanes = max(fwd or 0, bwd or 0) or (max(1, total // 2) if total else (1 if link else lanes_d))
    kmh = parse_speed(tags.get("maxspeed")) or kmh_d
    cap = cap_lane * lanes
    if link:
        kmh = round(kmh * LINK_FACTOR[1])
        cap = round(cap * LINK_FACTOR[0] * 2)  # a one-lane ramp still carries a good flow
    return CLASSES.index(cls), oneway, min(lanes, 6), kmh, cap


def build_streets(raw, to_xy, rings=None, point_in_ring=None):
    """raw: Overpass JSON (out body geom). Returns the columnar street graph and a summary string."""
    ways = [e for e in raw["elements"] if e["type"] == "way" and e.get("geometry")]
    uses = defaultdict(int)
    for w in ways:
        for i, n in enumerate(w["nodes"]):
            uses[n] += 2 if i in (0, len(w["nodes"]) - 1) else 1
    coord = {}
    for w in ways:
        for n, g in zip(w["nodes"], w["geometry"]):
            coord[n] = (g["lon"], g["lat"])

    names, name_idx = [""], {"": 0}
    node_idx = {}
    nodes = []

    def node(n):
        if n not in node_idx:
            node_idx[n] = len(nodes)
            nodes.append(coord[n])
        return node_idx[n]

    edges = []
    for w in ways:
        tags = w.get("tags", {})
        cls, oneway, lanes, kmh, cap = way_attrs(tags)
        name = tags.get("name") or tags.get("ref") or ""
        if name not in name_idx:
            name_idx[name] = len(names)
            names.append(name)
        ns = w["nodes"]
        if oneway == -1:
            ns = ns[::-1]
        start = 0
        for i in range(1, len(ns)):
            if i == len(ns) - 1 or uses[ns[i]] > 1:  # an intersection or the end: close this edge
                seg = ns[start:i + 1]
                pts = [coord[n] for n in seg]
                length = sum(math.dist(to_xy(*p), to_xy(*q)) for p, q in zip(pts, pts[1:]))
                if length > 0.5:
                    edges.append([node(seg[0]), node(seg[-1]), length, cls, lanes, kmh, cap, 1 if oneway else 0,
                                  name_idx[name], pts[1:-1]])
                start = i

    # Keep the largest connected piece (ignoring direction), so every edge is reachable.
    parent = list(range(len(nodes)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for e in edges:
        parent[find(e[0])] = find(e[1])
    size = defaultdict(int)
    for i in range(len(nodes)):
        size[find(i)] += 1
    main = max(size, key=size.get)
    edges = [e for e in edges if find(e[0]) == main]

    # Renumber the nodes still in use.
    used = sorted({e[0] for e in edges} | {e[1] for e in edges})
    remap = {old: new for new, old in enumerate(used)}
    q = lambda v: round(v * 1e5)
    flat = []
    for old in used:
        lon, lat = nodes[old]
        flat += [q(lon), q(lat)]
    geom = []
    for e in edges:
        prev = nodes[e[0]]
        d = []
        for p in e[9]:
            d += [q(p[0]) - q(prev[0]), q(p[1]) - q(prev[1])]
            prev = p
        geom.append(d)
    out = {
        "classes": CLASSES,
        "names": names,
        "nodes": flat,
        "edges": {
            "a": [remap[e[0]] for e in edges],
            "b": [remap[e[1]] for e in edges],
            "len": [round(e[2]) for e in edges],
            "cls": [e[3] for e in edges],
            "lanes": [e[4] for e in edges],
            "kmh": [e[5] for e in edges],
            "cap": [e[6] for e in edges],
            "oneway": [e[7] for e in edges],
            "name": [e[8] for e in edges],
        },
        "geom": geom,
    }
    km = defaultdict(float)
    for e in edges:
        km[CLASSES[e[3]]] += e[2] / 1000
    summary = (f"{len(used)} nodes, {len(edges)} edges; "
               + ", ".join(f"{c} {km[c]:.0f} km" for c in CLASSES if km[c]))
    return out, summary
