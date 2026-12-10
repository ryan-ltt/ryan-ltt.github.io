"""Where people go when they are not going to work (SPEC §5.1, §10).

Every OSM place that draws visitors gets an attractiveness weight for one trip purpose. Weights are relative
within a purpose (roughly "visitors on a typical day" for a small shop = 10) and are tuning knobs, not data.
Two purposes are seats instead, because students have to fit:
- school (kindergarten to grade 12): each school's floor area / 10 m2, scaled so the city's seats equal its
  school-age residents (5-14 plus most 15-19 year olds);
- campus (colleges and universities): the floor area of the non-home buildings inside each named campus outline
  / 15 m2. Unnamed outlines grouping several campuses and campuses inside another (U of T's colleges) are
  skipped; a campus mapped as a point (mostly small career colleges) gets CAMPUS_POINT_SEATS.

Output: attractiveness per zone and purpose, and a list of named major destinations (malls, hospitals,
campuses, stadiums, attractions, big parks, beaches) for the map, contracts and events.
"""

from collections import defaultdict

PURPOSES = ["shopping", "errands", "healthcare", "leisure", "worship", "school", "campus"]

QUERY = """
[out:json][timeout:600];
area(3600{rel})->.city;
(
  nwr["leisure"~"^(park|garden|nature_reserve|beach_resort|marina|golf_course|playground|swimming_pool|water_park)$"](area.city);
  nwr["natural"="beach"](area.city);
  nwr["amenity"~"^(ferry_terminal|marketplace|events_venue|conference_centre|casino)$"](area.city);
  nwr["shop"="mall"](area.city);
);
out tags bb;
"""

CAMPUS_QUERY = """
[out:json][timeout:300];
area(3600{rel})->.city;
(way["amenity"~"^(university|college)$"](area.city); relation["amenity"~"^(university|college)$"](area.city););
out geom;
"""

SHOP = {"mall": 400, "department_store": 150, "supermarket": 80, "wholesale": 40, "hardware": 20,
        "doityourself": 40, "furniture": 15, "electronics": 15, "convenience": 8}
AMENITY = {
    "errands": {"bank": 15, "post_office": 15, "library": 25, "townhall": 30, "courthouse": 20, "car_wash": 5,
                "fuel": 5, "veterinary": 6, "police": 5},
    "healthcare": {"hospital": 300, "clinic": 30, "doctors": 10, "dentist": 8, "pharmacy": 6},
    "leisure": {"restaurant": 12, "cafe": 8, "fast_food": 6, "bar": 10, "pub": 10, "nightclub": 20,
                "cinema": 60, "theatre": 60, "arts_centre": 20, "community_centre": 20, "events_venue": 60,
                "conference_centre": 80, "casino": 150, "ferry_terminal": 60},
    "worship": {"place_of_worship": 15},
    "shopping": {"marketplace": 60},
}
TOURISM = {"museum": 60, "gallery": 15, "attraction": 40, "zoo": 300, "theme_park": 300, "hotel": 10}
LEISURE = {"stadium": 400, "sports_centre": 30, "fitness_centre": 15, "ice_rink": 15, "swimming_pool": 10,
           "water_park": 60, "marina": 20, "golf_course": 30, "playground": 3}
PARK_M2 = 2000  # one unit of leisure per this much park, up to PARK_CAP
PARK_CAP = 400
BEACH = 150
SCHOOL_M2_PER_SEAT, SCHOOL_DEFAULT_SEATS = 10, 450
CAMPUS_M2_PER_SEAT = 15
CAMPUS_POINT_SEATS = 200
NAMED = {  # what makes the list of major destinations: purpose and minimum weight
    "shopping": 300, "healthcare": 250, "leisure": 150, "campus": 1000,
}


def classify(tags):
    """[(purpose, weight, is_area)] for one OSM element; weight None means 'by area or floor space'."""
    out = []
    shop = tags.get("shop")
    if shop:
        out.append(("shopping", SHOP.get(shop, 10), False))
    a = tags.get("amenity")
    for purpose, table in AMENITY.items():
        if a in table:
            out.append((purpose, table[a], False))
    if a == "school":
        out.append(("school", None, False))
    if a in ("university", "college") and tags.get("name"):
        out.append(("campus", None, True))
    if tags.get("tourism") in TOURISM:
        out.append(("leisure", TOURISM[tags["tourism"]], False))
    lei = tags.get("leisure")
    if lei in LEISURE:
        out.append(("leisure", LEISURE[lei], False))
    if lei in ("park", "garden", "nature_reserve"):
        out.append(("leisure", None, True))
    if tags.get("natural") == "beach" or lei == "beach_resort":
        out.append(("leisure", BEACH, False))
    if tags.get("landuse") == "retail":
        out.append(("shopping", None, True))
    return out


def campus_outlines(raw):
    """(type, id) -> shapely polygon for named campuses, from CAMPUS_QUERY (out geom)."""
    from shapely.geometry import LineString, Polygon
    from shapely.ops import polygonize, unary_union
    out = {}
    for e in raw["elements"]:
        if not e.get("tags", {}).get("name"):
            continue
        if e["type"] == "way" and len(e.get("geometry", [])) >= 4:
            out[("way", e["id"])] = Polygon([(g["lon"], g["lat"]) for g in e["geometry"]]).buffer(0)
        elif e["type"] == "relation":
            lines = [LineString([(g["lon"], g["lat"]) for g in m["geometry"]]) for m in e.get("members", [])
                     if m.get("role") == "outer" and len(m.get("geometry", [])) >= 2]
            polys = list(polygonize(unary_union(lines))) if lines else []
            if polys:
                out[("relation", e["id"])] = unary_union(polys)
    # Drop campuses that sit inside a bigger one (colleges of a university).
    keys = sorted(out, key=lambda k: -out[k].area)
    keep = {}
    for k in keys:
        if not any(big.contains(out[k].representative_point()) for big in keep.values()):
            keep[k] = out[k]
    return keep


def build_destinations(raws, blds, to_xy, cell_of, school_age, campuses):
    """raws: Overpass results (the jobs query and this module's QUERY). blds: buildings.Buildings.
    school_age: residents who need a school seat. campuses: campus_outlines(). Returns ({purpose: {cell:
    weight}}, named list, summary)."""
    seen = set()
    points = []  # (purpose, weight, lon, lat, name, kind)
    for raw in raws:
        for e in raw["elements"]:
            k = (e["type"], e["id"])
            if k in seen:
                continue
            seen.add(k)
            tags = e.get("tags", {})
            kinds = classify(tags)
            if not kinds:
                continue
            if e["type"] == "node":
                lon, lat, box = e["lon"], e["lat"], None
            elif e.get("bounds"):
                b = e["bounds"]
                lon, lat = (b["minlon"] + b["maxlon"]) / 2, (b["minlat"] + b["maxlat"]) / 2
                x0, y0 = to_xy(b["minlon"], b["minlat"])
                x1, y1 = to_xy(b["maxlon"], b["maxlat"])
                box = (x0, y0, x1, y1)
            else:
                continue
            name = tags.get("name", "")
            kind = tags.get("shop") or tags.get("amenity") or tags.get("tourism") or tags.get("leisure") \
                or tags.get("natural") or tags.get("landuse")
            for purpose, w, is_area in kinds:
                if purpose == "campus":
                    if e["type"] == "node":
                        w = CAMPUS_POINT_SEATS
                    elif k in campuses:
                        w = campus_seats(campuses[k], blds)
                    else:
                        continue  # unnamed grouping or inside another campus
                elif w is None:
                    w = weigh(purpose, box, lon, lat, blds, to_xy)
                if w and w > 0:
                    points.append([purpose, w, lon, lat, name, kind])

    # School seats match the school-age population.
    seats = sum(p[1] for p in points if p[0] == "school")
    for p in points:
        if p[0] == "school":
            p[1] *= school_age / seats

    by_zone = {purpose: defaultdict(float) for purpose in PURPOSES}
    for purpose, w, lon, lat, _, _ in points:
        by_zone[purpose][cell_of(*to_xy(lon, lat))] += w
    named = sorted(([p[4], p[5], p[0], round(p[1]), round(p[2], 5), round(p[3], 5)] for p in points
                    if p[4] and p[0] in NAMED and p[1] >= NAMED[p[0]]), key=lambda r: -r[3])
    counts = defaultdict(int)
    for p in points:
        counts[p[0]] += 1
    summary = (", ".join(f"{purpose} {counts[purpose]:,}" for purpose in PURPOSES)
               + f"; {len(named)} named major destinations")
    return by_zone, named, summary


def weigh(purpose, box, lon, lat, blds, to_xy):
    if purpose == "school":
        x, y = to_xy(lon, lat)
        i = blds.at(x, y)
        floor = blds.floor[i] if i is not None and blds.kind[i] != "home" else 0
        return floor / SCHOOL_M2_PER_SEAT if floor > 1500 else SCHOOL_DEFAULT_SEATS
    if box is None:
        return 0
    x0, y0, x1, y1 = box
    area = (x1 - x0) * (y1 - y0) * 0.6
    if purpose == "leisure":  # a park
        return min(PARK_CAP, area / PARK_M2)
    if purpose == "shopping":  # retail land
        return min(300, area / 2000)
    return 0


def campus_seats(outline, blds):
    from shapely.geometry import Point
    from shapely.prepared import prep
    lon0, lat0, lon1, lat1 = outline.bounds
    inside = prep(outline)
    x0, y0 = blds.to_xy(lon0, lat0)
    x1, y1 = blds.to_xy(lon1, lat1)
    floor = sum(blds.floor[i] for i in blds.near(x0, y0, x1, y1)
                if blds.kind[i] != "home" and inside.contains(Point(blds.lon[i], blds.lat[i])))
    return floor / CAMPUS_M2_PER_SEAT
