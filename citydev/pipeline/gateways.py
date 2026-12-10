"""Gateways (SPEC §5.1, §5.7, §10): where trips from the rest of the region enter and leave the city.

A gateway is a place a road or a rail line crosses the city boundary:
- road: a motorway, trunk, primary or secondary road crossing the boundary at a real angle (roads that run along
  it, like Steeles Avenue on the northern line, zigzag across it and don't count). Both carriageways of a divided
  road and its unnamed ramps and collectors are one gateway, with capacity per hour each way from the street graph;
- rail: a GO, UP or subway line crossing the boundary, with its weekday capacity per hour from the GTFS digest.

The number of people coming in is not set here: the sim derives it from jobs the city's own workers don't fill
and spreads it over gateways by capacity (and later, by where the trip is going).
"""

import math
from collections import defaultdict

from shapely.geometry import LineString, Point, shape
from shapely.prepared import prep

ROAD_CLASSES = ("motorway", "trunk", "primary", "secondary")
MERGE_M = 400  # crossings of the same road closer than this are one gateway
MIN_ANGLE = 35  # degrees between a road and the boundary for it to count as crossing
AT_BOUNDARY_M = 30  # a road ending this close to the boundary is taken to carry on beyond it
SAME_PLACE_M = 150  # crossings this close are one gateway whatever their names (express and collector lanes)


def build_gateways(boundary, streets, rail, to_xy):
    city = shape(boundary["geometry"])
    inside = prep(city)
    edge = city.boundary

    # Roads: edges with one end in the city and the other outside.
    nodes = streets["nodes"]
    lonlat = lambda i: (nodes[2 * i] / 1e5, nodes[2 * i + 1] / 1e5)
    E = streets["edges"]
    cls_ok = {streets["classes"].index(c) for c in ROAD_CLASSES}
    crossings = []  # (name, class, lon, lat, cap in, cap out)
    is_in = {}

    def node_in(i):
        if i not in is_in:
            is_in[i] = inside.contains(Point(*lonlat(i)))
        return is_in[i]

    for k in range(len(E["a"])):
        if E["cls"][k] not in cls_ok:
            continue
        a, b = E["a"][k], E["b"][k]
        ia, ib = node_in(a), node_in(b)
        seg = LineString([lonlat(a), lonlat(b)])
        if ia == ib:
            # Inside roads often stop exactly at the line (the road beyond is outside the data): a road that
            # comes up to the boundary and ends there.
            da, db = (edge.distance(Point(*lonlat(i))) * 1e5 for i in (a, b))
            if not ia or min(da, db) > AT_BOUNDARY_M or max(da, db) < AT_BOUNDARY_M:
                continue
            outer, inner = (a, b) if da < db else (b, a)
            (ox, oy), (ix, iy) = to_xy(*lonlat(outer)), to_xy(*lonlat(inner))
            if (oy - iy) < -0.6 * math.hypot(ox - ix, oy - iy):
                continue  # heading south to the lake shore, not to a neighbouring town
            p = edge.interpolate(edge.project(Point(*lonlat(outer))))
            ib = outer == a  # travelling a -> b goes into the city when a is the outer end
        else:
            cross = edge.intersection(seg)
            p = cross.representative_point() if not cross.is_empty else Point(*lonlat(b if ib else a))
        if angle_to(edge, p, seg, to_xy) < MIN_ANGLE:
            continue
        cap = E["cap"][k]
        if E["oneway"][k]:
            cap_in, cap_out = (cap, 0) if ib else (0, cap)
        else:
            cap_in = cap_out = cap
        name = streets["names"][E["name"][k]]
        crossings.append([name, streets["classes"][E["cls"][k]], p.x, p.y, cap_in, cap_out])

    gateways = []
    for c in sorted(crossings, key=lambda c: (not c[0], c[0], c[2])):  # named roads first
        x, y = to_xy(c[2], c[3])
        g = next((g for g in gateways if g["mode"] == "road" and (
            ((g["name"] == c[0] or not c[0]) and math.dist(to_xy(g["lon"], g["lat"]), (x, y)) < MERGE_M)
            or math.dist(to_xy(g["lon"], g["lat"]), (x, y)) < SAME_PLACE_M)), None)
        if g:
            key = (round(c[2], 4), round(c[3], 4), c[4], c[5])
            if key in g["_seen"]:  # the same carriageway found twice (crossing and approach)
                continue
            g["_seen"].add(key)
            if c[0] and len(c[0]) < len(g["name"]):  # "Highway 401" over "Highway 401 Express"
                g["name"] = c[0]
            g["capIn"] += c[4]
            g["capOut"] += c[5]
            if ROAD_CLASSES.index(c[1]) < ROAD_CLASSES.index(g["class"]):
                g["class"] = c[1]
        else:
            gateways.append({"mode": "road", "name": c[0] or c[1], "class": c[1], "lon": c[2], "lat": c[3],
                             "capIn": c[4], "capOut": c[5], "_seen": {(round(c[2], 4), round(c[3], 4), c[4], c[5])}})

    # Rail: each line's crossings of the boundary.
    for line in rail["lines"]:
        if line["mode"] not in ("regional", "subway"):
            continue
        peak = max(line.get("weekdayCapacityPerHour") or [0])
        seen = []
        for path in line["paths"]:
            cross = edge.intersection(LineString(path))
            pts = [cross] if cross.geom_type == "Point" else list(getattr(cross, "geoms", []))
            for p in pts:
                if p.geom_type != "Point":
                    p = p.representative_point()
                xy = to_xy(p.x, p.y)
                if any(math.dist(xy, s) < 1500 for s in seen):
                    continue
                seen.append(xy)
                gateways.append({"mode": "rail", "name": line["name"], "line": line["id"], "lon": p.x, "lat": p.y,
                                 "capIn": peak, "capOut": peak})

    for i, g in enumerate(gateways):
        g.pop("_seen", None)
        g["id"] = f"G{i:03d}"
        g["lon"], g["lat"] = round(g["lon"], 5), round(g["lat"], 5)
    by_mode = defaultdict(int)
    cap = defaultdict(int)
    for g in gateways:
        by_mode[g["mode"]] += 1
        cap[g["mode"]] += g["capIn"]
    summary = ", ".join(f"{by_mode[m]} {m} ({cap[m]:,} in per hour at capacity)" for m in ("road", "rail"))
    return gateways, summary


def angle_to(boundary, p, seg, to_xy):
    """Angle in degrees (0-90) between a road segment and the boundary near point p."""
    d = boundary.project(p)
    q0, q1 = boundary.interpolate(max(0, d - 0.0003)), boundary.interpolate(d + 0.0003)
    (bx0, by0), (bx1, by1) = to_xy(q0.x, q0.y), to_xy(q1.x, q1.y)
    (sx0, sy0), (sx1, sy1) = (to_xy(*c) for c in seg.coords)
    bu, su = (bx1 - bx0, by1 - by0), (sx1 - sx0, sy1 - sy0)
    nb, ns = math.hypot(*bu), math.hypot(*su)
    if not nb or not ns:
        return 90
    return math.degrees(math.acos(min(1, abs(bu[0] * su[0] + bu[1] * su[1]) / (nb * ns))))
