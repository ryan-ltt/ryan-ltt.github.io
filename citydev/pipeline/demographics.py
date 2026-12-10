"""Who lives in each zone (SPEC §5.1): ages, low income, employment and how people commute.

Sources, both from Toronto Open Data (Statistics Canada census by the City's neighbourhoods):
- 2021 profiles, 158 neighbourhoods: age groups, low income (LIM-AT) and neighbourhood names.
- 2016 profiles, 140 neighbourhoods: employment rate and main mode of commuting. 2016 is used for these on
  purpose: the 2021 census (May 2021) caught commuting mid-pandemic, with transit far below normal.

Each zone takes the average of the neighbourhoods its residents live in, weighted by residents per building,
so a zone straddling two neighbourhoods gets a blend. A zone with no residents uses the neighbourhood at its
centre. Shares are stored per mille (0-1000) to keep the file small.
"""

import csv
import json
import re
from collections import defaultdict

import numpy as np
import shapely
from shapely.geometry import shape
from shapely.strtree import STRtree

# 2021 workbook rows, by label (first match below the header).
AGE_ROWS = {
    "total": r"^Total - Age groups of the population",
    "a0_4": r"^ {4}0 to 4 years$", "a5_9": r"^ {4}5 to 9 years$", "a10_14": r"^ {4}10 to 14 years$",
    "a15_19": r"^ {4}15 to 19 years$", "a20_24": r"^ {4}20 to 24 years$", "a65": r"^ {2}65 years and over$",
}
LOW_INCOME_ROW = r"^Prevalence of low income based on the Low-income measure, after tax \(LIM-AT\) \(%\)$"
# 2016 CSV rows, by characteristic.
MODE_ROWS = {
    "total": r"^Total - Main mode of commuting", "drive": r"^ +Car, truck, van - as a driver$",
    "passenger": r"^ +Car, truck, van - as a passenger$", "transit": r"^ +Public transit$",
    "walk": r"^ +Walked$", "bike": r"^ +Bicycle$", "other": r"^ +Other method$",
}
EMPLOYMENT_ROW = r"^Employment rate$"

FIELDS = ["under5", "school", "age15_19", "age20_24", "seniors", "lowIncome", "employed",
          "drive", "passenger", "transit", "walk", "bike", "other"]


def num(v):
    try:
        return float(str(v).replace(",", ""))
    except ValueError:
        return 0.0


def load_2021(path):
    import openpyxl
    rows = list(openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0].iter_rows(values_only=True))
    names = rows[0][1:]
    numbers = [int(v) for v in rows[1][1:]]

    def row(pattern):
        return next(r[1:] for r in rows if re.search(pattern, str(r[0])))
    age = {k: row(p) for k, p in AGE_ROWS.items()}
    low = row(LOW_INCOME_ROW)
    out = {}
    for j, n in enumerate(numbers):
        t = num(age["total"][j]) or 1
        out[n] = {
            "name": names[j],
            "under5": num(age["a0_4"][j]) / t,
            "school": (num(age["a5_9"][j]) + num(age["a10_14"][j])) / t,
            "age15_19": num(age["a15_19"][j]) / t,
            "age20_24": num(age["a20_24"][j]) / t,
            "seniors": num(age["a65"][j]) / t,
            "lowIncome": num(low[j]) / 100,
        }
    return out


def load_2016(path):
    rows = list(csv.reader(open(path, encoding="latin-1")))
    head = rows[0]
    first = head.index("City of Toronto") + 1
    numbers = rows[1]

    def row(pattern):
        return next(r for r in rows if re.search(pattern, r[4]))
    modes = {k: row(p) for k, p in MODE_ROWS.items()}
    emp = row(EMPLOYMENT_ROW)
    out = {}
    for j in range(first, len(head)):
        t = num(modes["total"][j]) or 1
        rec = {k: num(modes[k][j]) / t for k in MODE_ROWS if k != "total"}
        rec["employed"] = num(emp[j]) / 100
        out[int(numbers[j])] = rec
    return out


def _owner(geojson_path, lons, lats):
    feats = json.load(open(geojson_path, encoding="utf-8"))["features"]
    geoms = [shape(f["geometry"]) for f in feats]
    ids = [int(f["properties"]["AREA_SHORT_CODE"]) for f in feats]
    tree = STRtree(geoms)
    pts = shapely.points(np.asarray(lons), np.asarray(lats))
    owner = [-1] * len(pts)
    for p, g in zip(*tree.query(pts, predicate="within")):
        if owner[p] < 0:
            owner[p] = ids[g]
    lost = [i for i, o in enumerate(owner) if o < 0]
    if lost:
        for p, g in zip(*tree.query_nearest(pts[lost])):
            owner[lost[p]] = ids[g]
    return owner


def zone_demographics(paths, keys, centres_lonlat, residents):
    """paths: dict with nbhd2021, nbhd2021_geo, nbhd2016, nbhd2016_geo. keys: zone keys in output order.
    residents: [(zone key, lon, lat, residents)] per building. Returns (fields per zone, neighbourhood index per
    zone, neighbourhood names, summary)."""
    p21, p16 = load_2021(paths["nbhd2021"]), load_2016(paths["nbhd2016"])
    lons = [r[1] for r in residents] + [c[0] for c in centres_lonlat]
    lats = [r[2] for r in residents] + [c[1] for c in centres_lonlat]
    own21 = _owner(paths["nbhd2021_geo"], lons, lats)
    own16 = _owner(paths["nbhd2016_geo"], lons, lats)
    n = len(residents)
    w21, w16 = defaultdict(lambda: defaultdict(float)), defaultdict(lambda: defaultdict(float))
    for (zone, _, _, res), a, b in zip(residents, own21[:n], own16[:n]):
        if res > 0:
            w21[zone][a] += res
            w16[zone][b] += res
    numbers = sorted(p21)
    names = [p21[k]["name"] for k in numbers]
    out = {f: [] for f in FIELDS}
    nbhd = []
    for z, key in enumerate(keys):
        a = w21.get(key) or {own21[n + z]: 1.0}
        b = w16.get(key) or {own16[n + z]: 1.0}
        ta, tb = sum(a.values()), sum(b.values())
        for f in FIELDS:
            src, wts, t = (p16, b, tb) if f in ("employed", "drive", "passenger", "transit", "walk", "bike",
                                                 "other") else (p21, a, ta)
            out[f].append(round(1000 * sum(src[k][f] * w for k, w in wts.items()) / t))
        nbhd.append(numbers.index(max(a, key=a.get)))
    summary = f"{len(p21)} neighbourhoods (2021), {len(p16)} (2016 commuting)"
    return out, nbhd, names, summary
