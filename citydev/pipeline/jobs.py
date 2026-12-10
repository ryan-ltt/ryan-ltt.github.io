"""Jobs (SPEC §10): OSM workplaces, calibrated to the Toronto Employment Survey 2024.

1. Every OSM workplace gets a weight in one of the survey's six categories: a building's floor area (footprint x
   storeys) over the floor space a job takes, a point of interest's typical staff, or land area for industrial
   and commercial land.
2. Each category is scaled to the survey's citywide total (Table 4).
3. Iterative proportional fitting pulls the totals inside Downtown and the Secondary Plan areas (Table 7, with
   boundaries from Toronto Open Data) to the surveyed numbers, keeping the city total.

Survey tables: Toronto Employment Survey 2024, City Planning (Open Government Licence - Toronto).
"""

import json
import math
from collections import defaultdict

from shapely.geometry import Point, Polygon, shape
from shapely.prepared import prep

CATEGORIES = ["manufacturing", "retail", "service", "office", "institutional", "community"]
SURVEY_SHEET = {  # TES category name -> ours
    "Manufacturing & Warehousing": "manufacturing", "Retail": "retail", "Service": "service",
    "Office": "office", "Institutional": "institutional", "Community & Entertainment": "community",
}

QUERY = """
[out:json][timeout:600];
area(3600{rel})->.city;
(
  nwr["building"~"^(commercial|office|retail|industrial|warehouse|hospital|school|university|college|hotel|government|civic|public|supermarket|manufacture|kindergarten|fire_station|train_station|transportation|stadium|church|mosque|temple|synagogue)$"](area.city);
  nwr["landuse"~"^(commercial|retail|industrial)$"](area.city);
  nwr["amenity"~"^(restaurant|cafe|fast_food|bar|pub|bank|clinic|doctors|dentist|pharmacy|school|college|university|hospital|kindergarten|childcare|library|community_centre|theatre|cinema|arts_centre|nightclub|police|fire_station|townhall|courthouse|post_office|fuel|car_wash|veterinary|place_of_worship|social_facility|nursing_home)$"](area.city);
  nwr["shop"](area.city);
  nwr["office"](area.city);
  nwr["craft"](area.city);
  nwr["tourism"~"^(hotel|motel|museum|gallery|attraction|zoo|theme_park)$"](area.city);
  nwr["leisure"~"^(stadium|sports_centre|fitness_centre|ice_rink)$"](area.city);
)->.all;
node.all;
out body;
(way.all; relation.all;);
out tags bb;
"""

# Floor space per job (m2) by category, for buildings.
M2_PER_JOB = {"manufacturing": 120, "retail": 45, "service": 40, "office": 22, "institutional": 60,
              "community": 90}
DEFAULT_STOREYS = {"manufacturing": 1, "retail": 1, "service": 2, "office": 4, "institutional": 3,
                   "community": 1}
BUILDING_CAT = {
    "commercial": "office", "office": "office", "government": "office", "civic": "office",
    "retail": "retail", "supermarket": "retail",
    "industrial": "manufacturing", "warehouse": "manufacturing", "manufacture": "manufacturing",
    "hospital": "institutional", "school": "institutional", "university": "institutional",
    "college": "institutional", "kindergarten": "institutional", "public": "institutional",
    "fire_station": "institutional",
    "hotel": "service", "train_station": "service", "transportation": "service",
    "stadium": "community", "church": "community", "mosque": "community", "temple": "community",
    "synagogue": "community",
}
# Land area per job (m2) for landuse polygons (they overlap buildings; the calibration evens it out).
LANDUSE = {"industrial": ("manufacturing", 400), "commercial": ("office", 300), "retail": ("retail", 250)}
# Typical staff at a point of interest with no building outline.
AMENITY = {
    "restaurant": ("service", 12), "cafe": ("service", 6), "fast_food": ("service", 10), "bar": ("service", 8),
    "pub": ("service", 10), "nightclub": ("community", 12), "bank": ("office", 12), "clinic": ("institutional", 15),
    "doctors": ("institutional", 6), "dentist": ("institutional", 5), "pharmacy": ("retail", 10),
    "school": ("institutional", 50), "college": ("institutional", 300), "university": ("institutional", 800),
    "hospital": ("institutional", 1500), "kindergarten": ("institutional", 8), "childcare": ("institutional", 8),
    "library": ("community", 12), "community_centre": ("community", 10), "theatre": ("community", 25),
    "cinema": ("community", 20), "arts_centre": ("community", 10), "police": ("institutional", 60),
    "fire_station": ("institutional", 20), "townhall": ("office", 100), "courthouse": ("office", 150),
    "post_office": ("service", 10), "fuel": ("retail", 4), "car_wash": ("service", 4),
    "veterinary": ("service", 6), "place_of_worship": ("community", 3), "social_facility": ("institutional", 10),
    "nursing_home": ("institutional", 60),
}
TOURISM = {"hotel": ("service", 40), "motel": ("service", 8), "museum": ("community", 40),
           "gallery": ("community", 8), "attraction": ("community", 15), "zoo": ("community", 300),
           "theme_park": ("community", 200)}
LEISURE = {"stadium": ("community", 150), "sports_centre": ("community", 15), "fitness_centre": ("service", 8),
           "ice_rink": ("community", 8)}
SHOP_JOBS = {"supermarket": 60, "department_store": 80, "mall": 200, "wholesale": 20}

# Downtown as the Official Plan defines it: Bathurst St, the CPR tracks and Rosedale Valley Rd, the Don River,
# and the lake (traced by hand; the Downtown Plan boundary isn't in the open data set).
DOWNTOWN = [
    (-79.4036, 43.6340), (-79.4106, 43.6640), (-79.4128, 43.6734), (-79.4005, 43.6748), (-79.3905, 43.6772),
    (-79.3835, 43.6782), (-79.3780, 43.6773), (-79.3700, 43.6760), (-79.3620, 43.6745), (-79.3575, 43.6700),
    (-79.3560, 43.6600), (-79.3545, 43.6500), (-79.3520, 43.6420), (-79.3500, 43.6380), (-79.3700, 43.6330),
    (-79.3850, 43.6320), (-79.4036, 43.6340),
]


def storeys(tags, cat):
    try:
        return max(1.0, float(tags["building:levels"]))
    except (KeyError, ValueError):
        pass
    try:
        return max(1.0, float(str(tags["height"]).split()[0]) / 3.6)
    except (KeyError, ValueError, IndexError):
        return DEFAULT_STOREYS[cat]


def workplaces(raw, to_xy):
    """Workplaces from the Overpass result: dicts with lon, lat, cat, w (unscaled jobs), key (OSM type and id),
    bounds (minlon, minlat, maxlon, maxlat, or None for a point) and building (the weight came from the element's
    own building outline)."""
    out = []
    for e in raw["elements"]:
        tags = e.get("tags", {})
        b = None
        if e["type"] == "node":
            lon, lat, area = e["lon"], e["lat"], 0.0
        else:
            b = e.get("bounds")
            if not b:
                continue
            lon, lat = (b["minlon"] + b["maxlon"]) / 2, (b["minlat"] + b["maxlat"]) / 2
            x0, y0 = to_xy(b["minlon"], b["minlat"])
            x1, y1 = to_xy(b["maxlon"], b["maxlat"])
            area = abs(x1 - x0) * abs(y1 - y0) * 0.6  # bounding box to footprint, roughly
        cat, w = None, 0.0
        bld = tags.get("building")
        own = bld in BUILDING_CAT and bool(area)
        if own:
            cat = BUILDING_CAT[bld]
            w = area * storeys(tags, cat) / M2_PER_JOB[cat]
        elif tags.get("landuse") in LANDUSE and area:
            cat, per = LANDUSE[tags["landuse"]]
            w = area / per
        elif tags.get("amenity") in AMENITY:
            cat, w = AMENITY[tags["amenity"]]
            if area:
                w = max(w, area * DEFAULT_STOREYS[cat] / M2_PER_JOB[cat] * 0.5)
        elif "shop" in tags:
            cat, w = "retail", SHOP_JOBS.get(tags["shop"], 5)
        elif "office" in tags:
            cat, w = "office", 20
        elif "craft" in tags:
            cat, w = "manufacturing", 8
        elif tags.get("tourism") in TOURISM:
            cat, w = TOURISM[tags["tourism"]]
        elif tags.get("leisure") in LEISURE:
            cat, w = LEISURE[tags["leisure"]]
        if cat and w > 0:
            out.append({"lon": lon, "lat": lat, "cat": cat, "w": min(w, 20000), "key": (e["type"], e["id"]),
                        "bounds": (b["minlon"], b["minlat"], b["maxlon"], b["maxlat"]) if b else None,
                        "building": own})
    return out


def load_survey(xlsx_path, year=2024):
    """Citywide totals by category, Downtown's total, and Secondary Plan totals by name, for `year`."""
    import openpyxl
    wb = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)

    def rows_with_year(sheet):
        col = None
        for row in wb[sheet].iter_rows(values_only=True):
            if col is None and year in row:
                col = row.index(year)  # the header row naming the years
                continue
            if col is not None and row and row[0] is not None:
                yield row, col

    city, downtown = {}, None
    for row, col in rows_with_year("Table 4"):
        label = next((c for c in row if isinstance(c, str)), None)
        if label in SURVEY_SHEET:
            city[SURVEY_SHEET[label]] = row[col]
    for row, col in rows_with_year("Table 5"):
        if "Downtown" in row:
            downtown = row[col]
    plans = {}
    for row in wb["Table 7"].iter_rows(values_only=True):
        if row and isinstance(row[0], int) and row[1]:
            plans[str(row[1]).rstrip("*").strip()] = row[8]  # Table 7 is 2024 only; last column is the total
    return city, downtown, plans


def build_jobs(raw, to_xy, survey_path, plans_geojson_path):
    """Returns the workplaces (see workplaces()) with "jobs" filled in, calibrated, and a summary string."""
    city_totals, downtown_total, plan_totals = load_survey(survey_path)
    pts = workplaces(raw, to_xy)

    # 2. Scale each category to its citywide total.
    by_cat = defaultdict(float)
    for p in pts:
        by_cat[p["cat"]] += p["w"]
    jobs = [p["w"] * city_totals[p["cat"]] / by_cat[p["cat"]] for p in pts]

    # 3. Regional targets: Downtown and each Secondary Plan area with a boundary.
    regions = [("Downtown", prep(Polygon(DOWNTOWN)), downtown_total)]
    plans = json.loads(open(plans_geojson_path, encoding="utf-8").read())
    for f in plans["features"]:
        name = f["properties"]["SECONDARY_PLAN_NAME"].replace("Proposed ", "").strip()
        if name in plan_totals and plan_totals[name] > 0:
            regions.append((name, prep(shape(f["geometry"])), plan_totals[name]))
    members = [[i for i, p in enumerate(pts) if g.contains(Point(p["lon"], p["lat"]))]
               for _, g, _ in regions]
    city_total = sum(city_totals.values())
    for _ in range(30):
        for (name, _, target), idx in zip(regions, members):
            have = sum(jobs[i] for i in idx)
            if have > 0:
                f = target / have
                for i in idx:
                    jobs[i] *= f
        f = city_total / sum(jobs)
        jobs = [j * f for j in jobs]
    worst = max((abs(sum(jobs[i] for i in idx) - t) / t, n) for (n, _, t), idx in zip(regions, members) if idx)

    for p, j in zip(pts, jobs):
        p["jobs"] = j
    summary = (f"{len(pts)} workplaces, {sum(jobs):,.0f} jobs, {len(regions)} surveyed areas fitted "
               f"(worst off by {worst[0]:.0%}: {worst[1]})")
    return pts, summary
