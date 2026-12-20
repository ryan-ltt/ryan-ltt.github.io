"""Surface parking lots: development sites, and car parking a development takes away (SPEC M6, player's ask 2026-12-19;
drivers feel it in M7).

OSM areas tagged amenity=parking inside the city, less garages, underground, rooftop and street-side parking. A
multipolygon's closed outer ways are each a lot; unclosed ones (split across several ways) are skipped. Lots under
MIN_M2 are too small to build on. Spaces are the capacity tag where it is a number, else the area / M2_PER_SPACE
(a space and its share of the aisles).

Output (`parking.json`): fields, and lots as [osm id, spaces, area m2, ring]: the ring's first point in 1e-5
degrees, then deltas, closed by returning to the start.
"""

import math

QUERY = """
[out:json][timeout:300];
area(3600{rel})->.city;
(
  way["amenity"="parking"](area.city);
  relation["amenity"="parking"]["type"="multipolygon"](area.city);
);
out tags geom;
"""

SKIP = {"underground", "multi-storey", "rooftop", "street_side", "lane", "on_street", "carports", "garage_boxes"}
MIN_M2 = 1000  # about 40 spaces: smaller lots are not development sites
M2_PER_SPACE = 25
SIMPLIFY_M = 2


def ring_area(xy):
    return abs(sum(xy[i][0] * xy[i - 1][1] - xy[i - 1][0] * xy[i][1] for i in range(len(xy)))) / 2


def build_parking(raw, to_xy, simplify):
    lots, skipped, unclosed = [], 0, 0
    for el in raw["elements"]:
        tags = el.get("tags", {})
        if tags.get("parking") in SKIP or tags.get("building"):
            skipped += 1
            continue
        if el["type"] == "way":
            rings = [el.get("geometry", [])]
        else:
            rings = [m.get("geometry", []) for m in el.get("members", []) if m.get("role") == "outer"]
        for geom in rings:
            pts = [(g["lon"], g["lat"]) for g in geom]
            if len(pts) < 4 or pts[0] != pts[-1]:
                unclosed += 1
                continue
            area = ring_area([to_xy(*p) for p in pts])
            if area < MIN_M2:
                continue
            cap = tags.get("capacity", "")
            spaces = int(cap) if cap.isdigit() and int(cap) > 0 else round(area / M2_PER_SPACE)
            ring = simplify(pts, SIMPLIFY_M)
            q = [(round(x * 1e5), round(y * 1e5)) for x, y in ring]
            flat = [q[0][0], q[0][1]]
            for i in range(1, len(q)):
                flat += [q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]]
            lots.append([el["id"], spaces, round(area), flat])
    lots.sort(key=lambda l: -l[2])
    summary = (f"{len(lots):,} lots over {MIN_M2} m2, {sum(l[1] for l in lots):,} spaces, "
               f"{math.fsum(l[2] for l in lots) / 1e6:.1f} km2 (skipped {skipped} garages and street parking, "
               f"{unclosed} unclosed rings)")
    return {"fields": ["id", "spaces", "areaM2", "ring"], "lots": lots}, summary
