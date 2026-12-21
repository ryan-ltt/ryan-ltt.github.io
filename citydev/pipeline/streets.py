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

The street as drawn lane by lane (SPEC §12.5 stage 2 groundwork, 2026-12-20), sides and directions along a->b:
  lanesF, lanesB: traffic lanes each way (B 0 when one-way), bus lanes among them: busF, busB
  centre: 1 with a centre (two-way turn) lane
  walk: sidewalks, bits 1 right, 2 left (OSM, else by class)
  park: street parking, bits 1 right, 2 left; 4 when OSM says (else unknown: the City's by-laws fill it later)
  bikeSide: where a painted or protected bike lane runs, bits 1 right, 2 left

Cycling (SPEC §5.3, §6.7): off-road trails (highway=cycleway, and paths and footways open to bikes) are edges of
class "trail" that cars can't use. Every edge has a bike class (BIKE): the better of its OSM cycleway tags and
the City of Toronto cycling network, matched onto the edges it runs along.
"""

import math
import re
from collections import defaultdict

CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street",
           "trail"]
BIKE = ["none", "shared", "painted", "protected", "trail"]
CITY_BIKE = [  # City cycling network INFRA_HIGHORDER prefix -> bike class
    ("Multi-Use Trail - Boulevard", 3), ("Multi-Use Trail", 4), ("Park Road", 4), ("Bi-Directional Cycle Track", 3),
    ("Cycle Track", 3), ("Bike Lane", 2), ("Sharrows", 1), ("Signed Route", 1),
]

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
    "trail": (0, 0, 0),
}
LINK_FACTOR = (0.5, 0.7)  # ramps: lanes default 1, speed and capacity reduced

QUERY = """
[out:json][timeout:600];
area(3600{rel})->.city;
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$"]
     ["area"!="yes"]["access"!~"^(private|no)$"](area.city);
  way["highway"="cycleway"]["access"!~"^(private|no)$"](area.city);
  way["highway"~"^(path|footway)$"]["bicycle"~"^(designated|yes)$"]["access"!~"^(private|no)$"](area.city);
);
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


def osm_bike(tags):
    vals = {str(tags.get(k, "")) for k in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right")}
    if vals & {"track", "opposite_track", "separate"}:
        return 3
    if vals & {"lane", "opposite_lane", "buffered_lane"}:
        return 2
    if vals & {"shared_lane", "share_busway", "opposite_share_busway"}:
        return 1
    return 0


YES_WALK = {"yes", "both", "separate", "right", "left"}
NO_WALK_CLASSES = {"motorway", "trunk", "trail"}


def side_bits(tags, key, yes, both_vals=("both",)):
    """Bits 1 right, 2 left, from key / key:both / key:left / key:right; None if untagged."""
    v = tags.get(key)
    out = None
    if v is not None:
        out = 3 if v in both_vals or (v in yes and v not in ("right", "left")) else 1 if v == "right" else 2 if v == "left" else 0
    if tags.get(key + ":both") is not None:
        out = 3 if tags[key + ":both"] in yes else 0
    for k, bit in ((":right", 1), (":left", 2)):
        if tags.get(key + k) is not None:
            out = ((out or 0) & ~bit) | (bit if tags[key + k] in yes else 0)
    return out


def count_designated(v):
    return sum(1 for x in str(v or "").split("|") if x.strip() == "designated")


def lane_detail(tags, cls, oneway, link):
    """(lanesF, lanesB, busF, busB, centre, walk, park, bikeSide) along the way as tagged (oneway=-1 already
    reversed by the caller)."""
    lanes_d = 1 if link else DEFAULTS[cls][0]
    total = parse_lanes(tags.get("lanes"))
    both = parse_lanes(tags.get("lanes:both_ways")) or 0
    if oneway:
        f, b = total or lanes_d, 0
    else:
        f, b = parse_lanes(tags.get("lanes:forward")), parse_lanes(tags.get("lanes:backward"))
        if not (f and b):
            if total:
                rest = total - both
                if not both and rest >= 3 and rest % 2:  # an odd count: lanes each way and a turn lane between
                    both, rest = 1, rest - 1
                half = max(1, rest // 2)
                f, b = f or max(1, rest - (b or half)), b or max(1, rest - (f or half))
            else:
                f, b = f or lanes_d, b or lanes_d
    bus_f = count_designated(tags.get("bus:lanes:forward")) or (count_designated(tags.get("bus:lanes")) if oneway else 0)
    bus_b = count_designated(tags.get("bus:lanes:backward"))
    if not (bus_f or bus_b) and tags.get("lanes:bus"):
        n = parse_lanes(tags.get("lanes:bus")) or 0
        bus_f, bus_b = (n, 0) if oneway else ((n + 1) // 2, n // 2)
    walk = side_bits(tags, "sidewalk", YES_WALK)
    if walk is None:
        walk = 0 if cls in NO_WALK_CLASSES or link else 3
    park = side_bits(tags, "parking", {"lane", "street_side", "yes", "on_kerb", "half_on_kerb", "both"})
    park = 0 if park is None else park | 4
    bike_vals = {"lane", "track", "buffered_lane", "opposite_lane", "opposite_track"}
    bike = side_bits(tags, "cycleway", bike_vals, both_vals=()) or 0
    sided = any(tags.get(f"cycleway:{x}") is not None for x in ("both", "left", "right"))
    if tags.get("cycleway") in bike_vals and oneway and not sided:
        bike = 1  # on a one-way street, a lane without a side is on the right
    return min(f, 8), min(b, 8), min(bus_f, f), min(bus_b, b), 1 if both else 0, walk, park, bike


def flip_sides(bits):
    """Right and left swapped (a way drawn against its one-way direction)."""
    return (bits & ~3) | ((bits & 1) << 1) | ((bits & 2) >> 1)


def way_attrs(tags):
    hw = tags["highway"]
    if hw in ("cycleway", "path", "footway"):
        return CLASSES.index("trail"), 0, 0, 0, 0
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


def city_bike_index(cycling_geojson, to_xy, step=15):
    """Sample points along the City cycling network: grid (30 m) -> [(x, y, ux, uy, class)]."""
    grid = defaultdict(list)
    for f in cycling_geojson["features"]:
        infra = f["properties"].get("INFRA_HIGHORDER") or ""
        cls = next((c for prefix, c in CITY_BIKE if infra.startswith(prefix)), 0)
        if not cls or not f.get("geometry"):
            continue
        g = f["geometry"]
        for line in (g["coordinates"] if g["type"] == "MultiLineString" else [g["coordinates"]]):
            pts = [to_xy(*c[:2]) for c in line]
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                d = math.hypot(x1 - x0, y1 - y0)
                if d < 0.5:
                    continue
                ux, uy = (x1 - x0) / d, (y1 - y0) / d
                for k in range(int(d // step) + 1):
                    x, y = x0 + ux * k * step, y0 + uy * k * step
                    grid[(int(x // 30), int(y // 30))].append((x, y, ux, uy, cls))
    return grid


def match_city_bike(pts_xy, grid, near=12, step=15):
    """Best City class that runs along at least half of an edge, else 0. Trails beside a road count as
    protected, not as trail."""
    samples = []
    for (x0, y0), (x1, y1) in zip(pts_xy, pts_xy[1:]):
        d = math.hypot(x1 - x0, y1 - y0)
        if d < 0.5:
            continue
        ux, uy = (x1 - x0) / d, (y1 - y0) / d
        samples += [(x0 + ux * k * step, y0 + uy * k * step, ux, uy) for k in range(int(d // step) + 1)]
    if not samples:
        return 0
    found = []
    for x, y, ux, uy in samples:
        best = 0
        for gx in (int(x // 30) - 1, int(x // 30), int(x // 30) + 1):
            for gy in (int(y // 30) - 1, int(y // 30), int(y // 30) + 1):
                for cx, cy, cux, cuy, cls in grid.get((gx, gy), ()):
                    if cls > best and abs(ux * cux + uy * cuy) > 0.9 and math.hypot(cx - x, cy - y) < near:
                        best = cls
        found.append(best)
    found.sort(reverse=True)
    return min(3, found[len(found) // 2])


def build_streets(raw, to_xy, cycling=None):
    """raw: Overpass JSON (out body geom); cycling: the City cycling network GeoJSON, optional. Returns the
    columnar street graph and a summary string."""
    city_grid = city_bike_index(cycling, to_xy) if cycling else {}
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
        bike = 4 if CLASSES[cls] == "trail" else osm_bike(tags)
        hw = tags["highway"]
        if CLASSES[cls] == "trail":
            detail = (0, 0, 0, 0, 0, 0, 0, 0)
        else:
            lf, lb, bf, bb, centre, walk, park, bside = lane_detail(tags, CLASSES[cls], oneway, hw.endswith("_link"))
            if oneway == -1:  # the edge runs against the way: its forward is the way's backward, its right the left
                lf, lb, bf, bb = lb or lf, 0, bb or bf, 0
                walk, park, bside = flip_sides(walk), flip_sides(park), flip_sides(bside)
            detail = (lf, lb, bf, bb, centre, walk, park, bside)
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
                    b = bike
                    if city_grid and b < 3 and CLASSES[cls] not in ("motorway", "trail"):
                        b = max(b, match_city_bike([to_xy(*p) for p in pts], city_grid))
                    edges.append([node(seg[0]), node(seg[-1]), length, cls, lanes, kmh, cap, 1 if oneway else 0,
                                  name_idx[name], pts[1:-1], b, detail])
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
        "bikeClasses": BIKE,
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
            "bike": [e[10] for e in edges],
            **{k: [e[11][i] for e in edges] for i, k in enumerate(
                ["lanesF", "lanesB", "busF", "busB", "centre", "walk", "park", "bikeSide"])},
        },
        "geom": geom,
    }
    km = defaultdict(float)
    for e in edges:
        km[CLASSES[e[3]]] += e[2] / 1000
    bike_km = defaultdict(float)
    for e in edges:
        bike_km[BIKE[e[10]]] += e[2] / 1000
    summary = (f"{len(used)} nodes, {len(edges)} edges; "
               + ", ".join(f"{c} {km[c]:.0f} km" for c in CLASSES if km[c])
               + "; cycling: " + ", ".join(f"{b} {bike_km[b]:.0f} km" for b in BIKE[1:]))
    return out, summary
