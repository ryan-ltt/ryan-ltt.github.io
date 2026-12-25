"""Water's edge: development lots keep off it (player's ask 2026-12-19: lots in parks, water, roads).

OSM water inside the city: lakes and ponds (natural=water), river areas (waterway=riverbank), the lake shore
(Lake Ontario's multipolygon, or coastline) and river centre lines (waterway=river, for rivers with no area). The
lake is far bigger than the city: each way's geometry is clipped to BBOX, and the lake closed along its edge.
Simplified; ponds under MIN_M2 are left out.

Output (`water.json`): {lines: river centre lines, areas: the rings round all the water and the islands in it (a point is
in water inside an odd number of them)}, each the first point in 1e-5 degrees, then deltas.
"""

import math

from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import linemerge, polygonize, unary_union

BBOX = (43.55, -79.70, 43.90, -79.10)  # south, west, north, east: the city and a margin

QUERY = """
[out:json][timeout:300];
area(3600{rel})->.city;
(
  way["natural"="water"](area.city);
  relation["natural"="water"](area.city);
  way["waterway"="riverbank"](area.city);
  relation["waterway"="riverbank"](area.city);
  way["natural"="coastline"](area.city);
  way["waterway"="river"](area.city);
);
out geom({s},{w},{n},{e});
""".replace("{s}", str(BBOX[0])).replace("{w}", str(BBOX[1])).replace("{n}", str(BBOX[2])).replace("{e}", str(BBOX[3]))

MIN_M2 = 400  # a pond smaller than a house lot is no obstacle
SIMPLIFY_M = 3
LAKE_ID = 1206310  # Lake Ontario's relation
LAKE = (-79.30, 43.60)  # a point well out in it
EDGE = 0.003  # degrees in from BBOX that the lake is closed: its shore is clipped a little short of BBOX in places


def ring_area(xy):
    return abs(sum(xy[i][0] * xy[i - 1][1] - xy[i - 1][0] * xy[i][1] for i in range(len(xy)))) / 2


def runs(geom):
    """A way's points as runs (a point outside the clip box comes back empty and splits the line)."""
    out, cur = [], []
    for g in geom or []:
        if g and "lon" in g:
            cur.append((g["lon"], g["lat"]))
        elif cur:
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return [r for r in out if len(r) >= 2]


def element_area(el):
    """An element's water as one shape: its closed rings, the ones inside others cut out."""
    geoms = [el.get("geometry")] if el["type"] == "way" else [m.get("geometry") for m in el.get("members", [])]
    lines = [LineString(r) for g in geoms for r in runs(g)]
    if not lines:
        return Polygon()
    merged = linemerge(lines) if len(lines) > 1 else lines[0]
    parts = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
    area = Polygon()
    cut = [p for p in parts if not p.is_ring]
    if cut and el["id"] == LAKE_ID:  # cut by BBOX: the piece with LAKE in it
        s, w, n, e = BBOX
        frame = box(w + EDGE, s + EDGE, e - EDGE, n - EDGE).exterior
        area = next((f for f in polygonize(unary_union([*cut, frame])) if f.contains(Point(LAKE))), area)
    for p in parts:
        if p.is_ring:
            area = area.symmetric_difference(Polygon(p).buffer(0))
    return area


def encode(pts, simplify):
    q = [(round(x * 1e5), round(y * 1e5)) for x, y in simplify(pts, SIMPLIFY_M)]
    flat = [q[0][0], q[0][1]]
    for i in range(1, len(q)):
        flat += [q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]]
    return flat


def build_water(raw, to_xy, simplify):
    lines, shapes = [], []
    for el in raw["elements"]:
        if el.get("tags", {}).get("waterway") == "river" and el["type"] == "way":
            lines += [encode(r, simplify) for r in runs(el.get("geometry"))]
        elif el.get("tags", {}).get("natural") != "coastline":
            shapes.append(element_area(el))
    water = unary_union(shapes)
    areas, small, m2 = [], 0, 0.0
    for poly in getattr(water, "geoms", [water]):
        size = ring_area([to_xy(*p) for p in poly.exterior.coords])
        if size < MIN_M2:
            small += 1
            continue
        for k, ring in enumerate([poly.exterior, *poly.interiors]):
            a = ring_area([to_xy(*p) for p in ring.coords])
            if a >= MIN_M2:
                areas.append(encode(list(ring.coords), simplify))
                m2 += -a if k else a
    return {"lines": lines, "areas": areas}, f"{len(lines):,} river lines, {len(areas):,} rings round {m2 / 1e6:,.0f} km2 of water " \
        f"(left out {small} ponds under {MIN_M2} m2)"
