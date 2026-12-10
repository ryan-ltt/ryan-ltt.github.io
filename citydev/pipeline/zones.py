"""Zones and residents (SPEC §5.2, §10).

Zones are hexagons 500 m across (flat side to flat side) on the pipeline's local metric grid (x = lon * KX,
y = lat * KY). A zone exists where there is a street node or an occupied building.

Residents come from the 2021 Census Geographic Attribute File (Statistics Canada, 2021_92-151_X.zip, which has
to be downloaded by hand into pipeline/.cache/ because the StatCan site blocks scripts). It lists every
dissemination block's population, grouped into dissemination areas (DAs) with one representative point each.
buildings.py places them in buildings.
"""

import csv
import io
import math
import zipfile
from pathlib import Path

HEX_ACROSS_M = 500
HEX_R = HEX_ACROSS_M / math.sqrt(3)  # centre to corner
TORONTO_CSD = "3520005"


# Statistics Canada Lambert (EPSG:3347): Lambert conformal conic on GRS80, inverse after Snyder (1987) 15-9.
_A, _F = 6378137.0, 1 / 298.257222101
_E = math.sqrt(_F * (2 - _F))
_LAT1, _LAT2, _LAT0, _LON0 = (math.radians(v) for v in (49, 77, 63.390675, -91.86666666666666))
_X0, _Y0 = 6200000.0, 3000000.0


def _m(lat):
    return math.cos(lat) / math.sqrt(1 - (_E * math.sin(lat)) ** 2)


def _t(lat):
    es = _E * math.sin(lat)
    return math.tan(math.pi / 4 - lat / 2) / ((1 - es) / (1 + es)) ** (_E / 2)


_N = (math.log(_m(_LAT1)) - math.log(_m(_LAT2))) / (math.log(_t(_LAT1)) - math.log(_t(_LAT2)))
_FF = _m(_LAT1) / (_N * _t(_LAT1) ** _N)
_RHO0 = _A * _FF * _t(_LAT0) ** _N


def lambert_to_lonlat(x, y):
    x, y = x - _X0, _RHO0 - (y - _Y0)
    rho = math.copysign(math.hypot(x, y), _N)
    t = (rho / (_A * _FF)) ** (1 / _N)
    lat = math.pi / 2 - 2 * math.atan(t)
    for _ in range(8):
        es = _E * math.sin(lat)
        lat = math.pi / 2 - 2 * math.atan(t * ((1 - es) / (1 + es)) ** (_E / 2))
    lon = math.atan2(x, y) / _N + _LON0
    return math.degrees(lon), math.degrees(lat)


def hex_of(x, y):
    """Pointy-top axial (q, r) of the hexagon containing metric point (x, y)."""
    q = (math.sqrt(3) / 3 * x - y / 3) / HEX_R
    r = (2 / 3 * y) / HEX_R
    # cube rounding
    cx, cz = q, r
    cy = -cx - cz
    rx, ry, rz = round(cx), round(cy), round(cz)
    dx, dy, dz = abs(rx - cx), abs(ry - cy), abs(rz - cz)
    if dx > dy and dx > dz:
        rx = -ry - rz
    elif dy > dz:
        ry = -rx - rz
    else:
        rz = -rx - ry
    return rx, rz


def hex_centre(q, r):
    return HEX_R * math.sqrt(3) * (q + r / 2), HEX_R * 1.5 * r


def load_census(path):
    """DA id -> {pop, dwellings, area_km2, lon, lat} for the City of Toronto."""
    das = {}
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        with z.open(name) as f:
            rows = csv.DictReader(io.TextIOWrapper(f, encoding="latin-1"))
            for row in rows:
                if row["CSDUID_SDRIDU"] != TORONTO_CSD:
                    continue
                da = das.setdefault(row["DAUID_ADIDU"], {
                    "pop": 0, "dwellings": 0, "area_km2": 0.0,
                    "lon": float(row["DARPLONG_ADLONG"]), "lat": float(row["DARPLAT_ADLAT"]),
                })
                da["pop"] += int(row["DBPOP2021_IDPOP2021"] or 0)
                da["dwellings"] += int(row["DBTDWELL2021_IDTLOG2021"] or 0)
                da["area_km2"] += float(row["DBAREA2021_IDSUP2021"] or 0)
    return das


def load_da_outlines(zip_path, das):
    """DA id -> shapely (Multi)Polygon in lon/lat, for the DAs in `das`, from the 2021 cartographic boundary file
    (Statistics Canada, lda_000b21a_e.zip, downloaded by hand). The shapefile is unpacked next to the zip once."""
    import shapefile
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    folder = Path(zip_path).with_suffix("")
    if not (folder / "lda_000b21a_e.shp").exists():
        with zipfile.ZipFile(zip_path) as z:
            for n in z.namelist():
                if n.endswith((".shp", ".shx", ".dbf")):
                    z.extract(n, folder)
    out = {}
    with shapefile.Reader(str(folder / "lda_000b21a_e")) as sf:
        names = [f[0] for f in sf.fields[1:]]
        key = names.index("DAUID")
        for i, rec in enumerate(sf.iterRecords()):
            if rec[key] not in das:
                continue
            shp = sf.shape(i)
            bounds = list(shp.parts) + [len(shp.points)]
            rings = [[lambert_to_lonlat(x, y) for x, y in shp.points[a:b]] for a, b in zip(bounds, bounds[1:])]
            # Shapefile outer rings run clockwise, holes counter-clockwise.
            outer = [Polygon(r) for r in rings if Polygon(r).exterior.is_ccw is False]
            holes = [Polygon(r) for r in rings if Polygon(r).exterior.is_ccw is True]
            geom = unary_union(outer)
            if holes:
                geom = geom.difference(unary_union(holes))
            out[rec[key]] = geom.buffer(0)
    return out
