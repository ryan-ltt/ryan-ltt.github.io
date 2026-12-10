"""People and jobs placed in real buildings (SPEC §10).

Residents: each building belongs to the census dissemination area (DA) whose outline contains it (2021
cartographic boundary file). Each DA's population is split over its home-like buildings by floor area
(footprint x storeys), keeping the DA total exact. A DA with no homes uses its other buildings; one with no
buildings at all keeps its people at its point. Without the outlines, a building goes to the DA whose point is
nearest relative to the DA's size (distance / radius of a circle with the DA's area).

Jobs: each calibrated workplace from jobs.py lands in a building. A workplace that is a building keeps it; a
point (a shop, a cafe) goes to the building it sits in, or the nearest within 50 m; an area (industrial land,
a campus) is spread over the non-home buildings inside it by floor area. Anything left over stays a point.

Buildings with nobody in them are dropped.
"""

import math
from collections import defaultdict

import numpy as np

# Building types and how to treat them: (kind, default storeys). kind: home, mixed (unknown, could be either),
# work, or skip (garages, sheds, roofs: never people or jobs).
HOME = {"detached": 2, "house": 2, "semidetached_house": 2, "terrace": 2, "apartments": 8, "residential": 3,
        "dormitory": 4, "bungalow": 1, "semi": 2, "duplex": 2, "triplex": 3, "townhouse": 3, "flats": 4}
SKIP = {"garage", "garages", "shed", "roof", "carport", "outbuilding", "construction", "parking", "toilets",
        "bridge", "greenhouse", "hut", "kiosk", "service", "ruins", "container", "tent", "grandstand",
        "storage_tank", "silo", "water_tower", "boathouse", "barn", "farm_auxiliary", "transformer_tower"}
MIXED_HOME_WEIGHT = 0.5  # building=yes counts half as much as a known home of the same floor area
MIN_DA_RADIUS = 150
POINT_SNAP_M = 50
CELL = 100  # spatial index bucket, m


def storeys(tags, default):
    for key, div in (("building:levels", 1), ("height", 3.4)):
        try:
            return max(1.0, float(str(tags[key]).split()[0].split(";")[0]) / div)
        except (KeyError, ValueError, IndexError):
            pass
    return default


class Buildings:
    def __init__(self, elements, to_xy):
        self.to_xy = to_xy
        self.key, self.lon, self.lat, self.x, self.y = [], [], [], [], []
        self.box, self.floor, self.kind = [], [], []
        seen = set()
        for e in elements:
            k = (e["type"], e["id"])
            b = e.get("bounds")
            if k in seen or not b:
                continue
            seen.add(k)
            tag = e.get("tags", {}).get("building", "yes")
            if tag in SKIP:
                continue
            x0, y0 = to_xy(b["minlon"], b["minlat"])
            x1, y1 = to_xy(b["maxlon"], b["maxlat"])
            footprint = max(20.0, (x1 - x0) * (y1 - y0) * 0.6)
            kind = "home" if tag in HOME else "mixed" if tag == "yes" else "work"
            self.key.append(k)
            self.lon.append((b["minlon"] + b["maxlon"]) / 2)
            self.lat.append((b["minlat"] + b["maxlat"]) / 2)
            self.x.append((x0 + x1) / 2)
            self.y.append((y0 + y1) / 2)
            self.box.append((x0, y0, x1, y1))
            self.floor.append(footprint * storeys(e.get("tags", {}), HOME.get(tag, 1)))
            self.kind.append(kind)
        self.index = {k: i for i, k in enumerate(self.key)}
        self.grid = defaultdict(list)
        for i, (x, y) in enumerate(zip(self.x, self.y)):
            self.grid[(int(x // CELL), int(y // CELL))].append(i)
        n = len(self.key)
        self.res = [0.0] * n
        self.dwell = [0.0] * n
        self.jobs = [defaultdict(float) for _ in range(n)]
        self.extra = []  # people or jobs with no building: (lon, lat, res, dwell, {cat: jobs})

    def near(self, x0, y0, x1, y1):
        for gx in range(int(x0 // CELL), int(x1 // CELL) + 1):
            for gy in range(int(y0 // CELL), int(y1 // CELL) + 1):
                yield from self.grid.get((gx, gy), ())

    # ------------------------------------------------------------ residents

    def place_residents(self, das, to_xy, outlines=None):
        ids = list(das)
        if outlines:
            owner_of = self._owners_by_outline(ids, outlines)
        else:
            owner_of = self._owners_by_distance(ids, das, to_xy)
        members = defaultdict(list)
        for i, o in owner_of.items():
            members[o].append(i)
        stats = defaultdict(int)
        for o, d in enumerate(ids):
            da = das[d]
            here = members.get(o, [])
            idx = [i for i in here if self.kind[i] in ("home", "mixed")]
            stats["homes" if idx else "other buildings" if here else "no building"] += 1
            idx = idx or here
            weight = [self.floor[i] * (1 if self.kind[i] == "home" else MIXED_HOME_WEIGHT) for i in idx]
            total = sum(weight)
            if not idx or total <= 0:
                if da["pop"] or da["dwellings"]:
                    self.extra.append((da["lon"], da["lat"], da["pop"], da["dwellings"], {}))
                continue
            # Whole people per building, keeping the DA total exact (largest remainder).
            share = [da["pop"] * w / total for w in weight]
            whole = [int(v) for v in share]
            for j in sorted(range(len(idx)), key=lambda j: whole[j] - share[j])[:da["pop"] - sum(whole)]:
                whole[j] += 1
            for i, w, p in zip(idx, weight, whole):
                self.res[i] += p
                self.dwell[i] += da["dwellings"] * w / total
        return dict(stats)

    def _owners_by_outline(self, ids, outlines):
        """building index -> DA position, every building (homes are picked later)."""
        import shapely
        from shapely.strtree import STRtree
        geoms = [outlines[d] for d in ids]
        tree = STRtree(geoms)
        pts = shapely.points(np.array(self.lon), np.array(self.lat))
        owner = {}
        for b, g in zip(*tree.query(pts, predicate="within")):
            owner.setdefault(int(b), int(g))
        lost = [b for b in range(len(pts)) if b not in owner]  # on the shoreline or a sliver between outlines
        if lost:
            for b, g in zip(*tree.query_nearest(pts[lost])):
                owner.setdefault(lost[int(b)], int(g))
        return owner

    def _owners_by_distance(self, ids, das, to_xy):
        dx = np.array([to_xy(das[d]["lon"], das[d]["lat"])[0] for d in ids])
        dy = np.array([to_xy(das[d]["lon"], das[d]["lat"])[1] for d in ids])
        rad = np.array([max(MIN_DA_RADIUS, math.sqrt(das[d]["area_km2"] * 1e6 / math.pi)) for d in ids])
        homes = [i for i, k in enumerate(self.kind) if k in ("home", "mixed")]
        bx, by = np.array([self.x[i] for i in homes]), np.array([self.y[i] for i in homes])
        owner = np.empty(len(homes), dtype=int)
        for s in range(0, len(homes), 2000):
            d = np.hypot(bx[s:s + 2000, None] - dx[None, :], by[s:s + 2000, None] - dy[None, :]) / rad[None, :]
            owner[s:s + 2000] = d.argmin(axis=1)
        return {i: int(o) for i, o in zip(homes, owner)}

    # ------------------------------------------------------------ jobs

    def place_jobs(self, workplaces, to_xy):
        stats = defaultdict(int)
        for wp in workplaces:
            cat, jobs = wp["cat"], wp["jobs"]
            if wp["building"] and wp["key"] in self.index:
                self.jobs[self.index[wp["key"]]][cat] += jobs
                stats["own building"] += 1
                continue
            if wp["bounds"] and not wp["building"]:
                x0, y0 = to_xy(wp["bounds"][0], wp["bounds"][1])
                x1, y1 = to_xy(wp["bounds"][2], wp["bounds"][3])
                if (x1 - x0) * (y1 - y0) > 2500:  # an area: spread over the work buildings inside
                    inside = [i for i in self.near(x0, y0, x1, y1)
                              if x0 <= self.x[i] <= x1 and y0 <= self.y[i] <= y1]
                    pick = [i for i in inside if self.kind[i] != "home"] or inside
                    total = sum(self.floor[i] for i in pick)
                    if total > 0:
                        for i in pick:
                            self.jobs[i][cat] += jobs * self.floor[i] / total
                        stats["spread over an area"] += 1
                        continue
            x, y = to_xy(wp["lon"], wp["lat"])
            i = self.at(x, y)
            if i is None:
                self.extra.append((wp["lon"], wp["lat"], 0, 0, {cat: jobs}))
                stats["no building"] += 1
            else:
                self.jobs[i][cat] += jobs
                stats["snapped to a building"] += 1
        return dict(stats)

    def at(self, x, y):
        """The smallest building containing (x, y), else the nearest within POINT_SNAP_M."""
        best, best_area, near, near_d = None, None, None, POINT_SNAP_M
        for i in self.near(x - 250, y - 250, x + 250, y + 250):
            x0, y0, x1, y1 = self.box[i]
            if x0 <= x <= x1 and y0 <= y <= y1:
                a = (x1 - x0) * (y1 - y0)
                if best is None or a < best_area:
                    best, best_area = i, a
            d = math.hypot(self.x[i] - x, self.y[i] - y)
            if d < near_d:
                near, near_d = i, d
        return best if best is not None else near

    # ------------------------------------------------------------ output

    def occupied(self):
        """(lon, lat, residents, dwellings, {cat: jobs}) for every building or point with anyone in it."""
        out = [(self.lon[i], self.lat[i], self.res[i], self.dwell[i], self.jobs[i])
               for i in range(len(self.key)) if self.res[i] > 0 or self.jobs[i]]
        return out + self.extra
