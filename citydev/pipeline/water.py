"""Water's edge: development lots keep off it (player's ask 2026-12-19: lots in parks, water, roads).

OSM water inside the city: lakes and ponds (natural=water), river areas (waterway=riverbank), the lake shore
(Lake Ontario's multipolygon, or coastline) and river centre lines (waterway=river, for rivers with no area). Only
the edges are kept (the lake is far bigger than the city): each way's geometry clipped to BBOX, split where it
leaves it, simplified. Ponds under MIN_M2 are left out.

Output (`water.json`): lines as rings or runs: the first point in 1e-5 degrees, then deltas.
"""

import math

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


def build_water(raw, to_xy, simplify):
    lines, small = [], 0
    for el in raw["elements"]:
        geoms = [el.get("geometry")] if el["type"] == "way" else [m.get("geometry") for m in el.get("members", [])]
        for geom in geoms:
            for pts in runs(geom):
                closed = len(pts) >= 4 and pts[0] == pts[-1]
                if closed and el.get("tags", {}).get("waterway") != "river" and ring_area([to_xy(*p) for p in pts]) < MIN_M2:
                    small += 1
                    continue
                line = simplify(pts, SIMPLIFY_M)
                q = [(round(x * 1e5), round(y * 1e5)) for x, y in line]
                flat = [q[0][0], q[0][1]]
                for i in range(1, len(q)):
                    flat += [q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]]
                lines.append(flat)
    km = 0.0
    for flat in lines:
        x, y = flat[0], flat[1]
        for i in range(2, len(flat), 2):
            a = to_xy(x / 1e5, y / 1e5)
            x, y = x + flat[i], y + flat[i + 1]
            b = to_xy(x / 1e5, y / 1e5)
            km += math.dist(a, b) / 1000
    return {"lines": lines}, f"{len(lines):,} edges, {km:,.0f} km (left out {small} ponds under {MIN_M2} m2)"
