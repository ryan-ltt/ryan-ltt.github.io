"""Toronto's buildings as map tiles, from the City of Toronto's 3D Massing open data (SPEC: How developments look,
stage 1). Contains information licensed under the Open Government Licence - Toronto.

Sources (in .cache/, downloaded by hand from open.toronto.ca/dataset/3d-massing, 2026 release):
- 3dmassing_2026.zip: the shapefile. Every building's outline and height (metres above the ground), in web-map
  metres (EPSG:3857). Ordinary buildings ("Geospatial Competency Centre") are one outline each, some split into
  parts of their own heights. Detailed models ("City Planning", mostly downtown towers) come as thousands of
  flattened faces with one height for the whole building, so they are taken from:
- 3dmassing_mp_2026.zip: the same buildings as 3D faces (a File Geodatabase, one table per tile). A detailed
  model's upward faces, each drawn up to its own height, give its real stepped shape: a podium roof ring at 20 m
  and a tower roof at 188 m make a tower on a podium.

Each building gets an id (the tile features' id) and, for the click panel: what OpenStreetMap calls it (k: its
amenity, shop, office or building tag; n: its name) and the simulation's buildings inside it (s: indices into
buildings.json, comma separated), matched by which outline holds them.

Out: ../data/toronto/buildings/{z}/{x}/{y}.pbf, Mapbox vector tiles (layer "buildings"), zooms 12 to 14 (the map
asks for 512-pixel tiles, so these show from map zoom 13, 14 and 15, and overzooms 14). The map parses a tile again
for each zoom it shows it at, and a tilted camera shows several at once: a downtown tile at zoom 13 with every
building took over a second, leaving blocks empty while it parsed, so the full detail is split four ways at 14.) Needs pyshp, shapely and pyogrio. Run: python citydev/pipeline/massing.py
"""

import json
import pickle
import math
import shutil
import struct
import time
import zipfile
from collections import defaultdict
from pathlib import Path

import numpy as np
import pyogrio
import shapefile
import shapely
from shapely.geometry import Polygon, shape
from shapely.geometry.polygon import orient

HERE = Path(__file__).resolve().parent
CACHE = HERE / ".cache"
OUT = HERE.parent / "data" / "toronto"
SHP_ZIP = CACHE / "3dmassing_2026.zip"
MP_ZIP = CACHE / "3dmassing_mp_2026.zip"
SHP_DIR = CACHE / "massing"
MP_DIR = CACHE / "massing_mp"
DETAILED = "City Planning"

R = 6378137.0
HALF = math.pi * R  # half the web-map world, metres
ZOOMS = {  # zoom: (extent, simplify metres, least footprint m² (web-map metres), keep the click info)
    12: (4096, 3.0, 600.0, False),
    13: (8192, 1.0, 60.0, True),
    14: (8192, 0.25, 0.0, True),
}
BUFFER = 1 / 64  # of a tile, drawn past its edge
ROOF_COS = 0.3  # a face this close to flat (cosine of its tilt) is a roof
STEP_M = 3.0  # a detailed model's roofs are merged by height to this (a storey)
LEAST_PART_M2 = 8.0  # smaller roof pieces of a detailed model are dropped (web-map m², about 4 m² on the ground)
SNAP_M = 12.0  # a simulation building or OpenStreetMap point this near an outline (web-map metres) joins it


def merc(lon, lat):
    lat = max(-85.0, min(85.0, lat))
    return lon * math.pi / 180 * R, R * math.log(math.tan(math.pi / 4 + lat * math.pi / 360))


# ---------------------------------------------------------------- reading


def unzip(zip_path, folder):
    if not folder.exists():
        print(f"  unzipping {zip_path.name}...")
        zipfile.ZipFile(zip_path).extractall(folder)


def read_ordinary():
    """Ordinary buildings from the shapefile: {id: [(polygon, height)]}, and the detailed models' tiles."""
    r = shapefile.Reader(str(next(SHP_DIR.glob("*.shp")).with_suffix("")))
    parts = defaultdict(list)
    tiles = set()
    for rec, sh in zip(r.iterRecords(fields=["buildingid", "source", "bldgheight", "tile"]), r.iterShapes()):
        bid, src, h, tile = rec
        tiles.add(tile)
        if src == DETAILED or not h or h <= 0:
            continue
        g = shape(sh.__geo_interface__)
        if g.geom_type == "MultiPolygon":
            g = max(g.geoms, key=lambda p: p.area)
        if not g.is_valid:
            g = g.buffer(0)
            if g.geom_type == "MultiPolygon":
                g = max(g.geoms, key=lambda p: p.area)
        if g.is_empty or g.area < 1:
            continue
        parts[bid].append((g, float(h)))
    return parts, tiles


def wkb_faces(b):
    """The faces of a 3D geometry in (ISO or EWKB) WKB: lists of (x, y, z) exterior rings."""
    faces = []

    def geom(o):
        order = "<" if b[o] == 1 else ">"
        (t,) = struct.unpack_from(order + "I", b, o + 1)
        o += 5
        if t & 0xE0000000:  # EWKB: flags in the top bits
            has_z, has_m, base = bool(t & 0x80000000), bool(t & 0x40000000), t & 0xFFFF
        else:  # ISO: thousands
            has_z, has_m, base = t // 1000 in (1, 3), t // 1000 in (2, 3), t % 1000
        dims = 2 + has_z + has_m
        if base in (3, 17):  # polygon, triangle
            (nr,) = struct.unpack_from(order + "I", b, o)
            o += 4
            for k in range(nr):
                (n,) = struct.unpack_from(order + "I", b, o)
                o += 4
                pts = np.frombuffer(b, dtype=order + "f8", count=n * dims, offset=o).reshape(n, dims)
                o += 8 * n * dims
                if k == 0:
                    faces.append(pts[:, :3] if has_z else np.c_[pts[:, :2], np.zeros(n)])
            return o
        if base in (6, 7, 15, 16):  # multipolygon, collection, polyhedral surface, TIN
            (n,) = struct.unpack_from(order + "I", b, o)
            o += 4
            for _ in range(n):
                o = geom(o)
            return o
        raise ValueError(f"WKB type {t}")

    geom(0)
    return faces


def read_detailed(tiles):
    """Detailed models from the 3D faces: {(tile, id): [(polygon, height)]}, roofs merged by height."""
    gdb = str(next(MP_DIR.glob("*.gdb")))
    out = {}
    for tile in sorted(tiles):
        sql = (f'SELECT buildingid, CAST(SHAPE AS geometry(MULTIPOLYGONZ)) AS g FROM "Multipatch_{tile}" '
               f"WHERE source = '{DETAILED}'")
        try:
            _, _, geoms, fields = pyogrio.raw.read(gdb, sql=sql)
        except Exception as e:  # a tile with none of them, or no table
            if "no such" not in str(e).lower() and "not found" not in str(e).lower():
                print(f"  {tile}: {str(e)[:80]}")
            continue
        faces = defaultdict(list)
        for bid, g in zip(fields[0], geoms):
            if g is not None:
                faces[int(bid)] += wkb_faces(g)
        for bid, fs in faces.items():
            z0 = min(float(f[:, 2].min()) for f in fs)
            bins = defaultdict(list)
            for f in fs:
                if len(f) < 3:
                    continue
                # Newell's normal: how flat the face is
                x, y, z = f[:, 0], f[:, 1], f[:, 2]
                x1, y1, z1 = np.roll(x, -1), np.roll(y, -1), np.roll(z, -1)
                nx = float(((y - y1) * (z + z1)).sum())
                ny = float(((z - z1) * (x + x1)).sum())
                nz = float(((x - x1) * (y + y1)).sum())
                nl = math.sqrt(nx * nx + ny * ny + nz * nz)
                if nl == 0 or abs(nz) / nl < ROOF_COS:
                    continue
                h = float(z.mean()) - z0
                if h < 1:
                    continue
                p = Polygon(f[:, :2])
                if not p.is_valid:
                    p = p.buffer(0)
                if p.area < 0.01:
                    continue
                bins[round(h / STEP_M) * STEP_M].append(p)
            # Each piece is drawn from the ground up, so a lower roof keeps only what no taller one covers.
            parts = []
            covered = None
            for h, ps in sorted(bins.items(), reverse=True):
                u = shapely.union_all(ps).buffer(0.05).buffer(-0.05)
                here = u if covered is None else u.difference(covered)
                covered = u if covered is None else shapely.union(covered, u)
                here = here.buffer(-0.3).buffer(0.3).simplify(0.25)  # slivers between steps go
                for p in getattr(here, "geoms", [here]):
                    if p.geom_type == "Polygon" and p.area >= LEAST_PART_M2:
                        parts.append((p, h))
            if parts:
                out[(tile, bid)] = parts
    return out


# ---------------------------------------------------------------- matching


def sim_points():
    """The simulation's buildings (buildings.json) as web-map points, in its order."""
    b = json.loads((OUT / "buildings.json").read_text())
    lon = np.cumsum(np.array(b["lon"], dtype=np.int64)) / 1e5
    lat = np.cumsum(np.array(b["lat"], dtype=np.int64)) / 1e5
    return [merc(x, y) for x, y in zip(lon, lat)]


KIND_TAGS = ("amenity", "shop", "office", "leisure", "tourism", "healthcare", "building")


def osm_points():
    """OpenStreetMap's buildings (the pipeline's cache): [(x, y, kind, name)] at the middle of each one's bounds."""
    out = []
    for f in sorted(CACHE.glob("buildings-*.json")):
        for e in json.loads(f.read_text(encoding="utf8"))["elements"]:
            t = e.get("tags", {})
            bb = e.get("bounds")
            if not bb:
                continue
            kind = next((f"{k}={t[k]}" for k in KIND_TAGS if t.get(k) and t[k] not in ("yes", "no")), "")
            name = t.get("name", "")
            if not kind and not name:
                continue
            x, y = merc((bb["minlon"] + bb["maxlon"]) / 2, (bb["minlat"] + bb["maxlat"]) / 2)
            out.append((x, y, kind, name))
    return out


def match(points, footprints):
    """For each point, the footprint holding it (or the nearest within SNAP_M), else -1."""
    tree = shapely.STRtree(footprints)
    pts = shapely.points(np.array(points, dtype=float).reshape(-1, 2))
    hit = np.full(len(pts), -1, dtype=np.int64)
    pi, fi = tree.query(pts, predicate="intersects")
    hit[pi] = fi
    left = np.flatnonzero(hit < 0)
    if len(left):
        pi, fi = tree.query_nearest(pts[left], max_distance=SNAP_M)
        hit[left[pi]] = fi
    return hit


# ---------------------------------------------------------------- tiles


def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def field(num, wire, payload):
    if wire == 0:
        return varint(num << 3) + varint(payload)
    return varint((num << 3) | 2) + varint(len(payload)) + payload


def zigzag(n):
    return (n << 1) ^ (n >> 31)


def encode_polygon(poly, x0, y0, scale, extent):
    """MVT geometry commands for a polygon (web-map metres) in a tile at (x0, y0 top-left), or None if empty."""
    cmds = []
    cx = cy = 0
    # MVT: an outer ring has positive area by the surveyor's formula in tile space (y down). Flipping y reverses
    # the sign, so it is clockwise (negative) in map metres; MapLibre draws walls only on rings' outer side.
    poly = orient(poly, -1.0)
    for ring in [poly.exterior, *poly.interiors]:
        c = np.asarray(ring.coords)[:-1]
        tx = np.round((c[:, 0] - x0) * scale).astype(np.int64)
        ty = np.round((y0 - c[:, 1]) * scale).astype(np.int64)
        keep = np.ones(len(tx), dtype=bool)
        keep[1:] = (tx[1:] != tx[:-1]) | (ty[1:] != ty[:-1])
        tx, ty = tx[keep], ty[keep]
        if len(tx) > 1 and tx[-1] == tx[0] and ty[-1] == ty[0]:
            tx, ty = tx[:-1], ty[:-1]
        if len(tx) < 3:
            if ring is poly.exterior:
                return None
            continue
        area = float(np.sum(tx * np.roll(ty, -1) - np.roll(tx, -1) * ty))
        if area == 0:
            if ring is poly.exterior:
                return None
            continue
        cmds.append((1 & 7) | (1 << 3))
        cmds += [zigzag(int(tx[0] - cx)), zigzag(int(ty[0] - cy))]
        cx, cy = int(tx[0]), int(ty[0])
        cmds.append((2 & 7) | ((len(tx) - 1) << 3))
        for k in range(1, len(tx)):
            cmds += [zigzag(int(tx[k] - cx)), zigzag(int(ty[k] - cy))]
            cx, cy = int(tx[k]), int(ty[k])
        cmds.append((7 & 7) | (1 << 3))
    return cmds


def encode_tile(features, x0, y0, size, extent):
    """One tile: features [(id, polygon, props)] as a layer "buildings"."""
    keys, key_ix, values, value_ix = [], {}, [], {}
    scale = extent / size
    out = bytearray()

    def tag(k, v):
        if k not in key_ix:
            key_ix[k] = len(keys)
            keys.append(k)
        vk = (type(v).__name__, v)
        if vk not in value_ix:
            value_ix[vk] = len(values)
            values.append(v)
        return [key_ix[k], value_ix[vk]]

    for fid, poly, props in features:
        for p in getattr(poly, "geoms", [poly]):
            if p.geom_type != "Polygon":
                continue
            cmds = encode_polygon(p, x0, y0, scale, extent)
            if not cmds:
                continue
            tags = []
            for k, v in props.items():
                tags += tag(k, v)
            f = field(1, 0, fid) + field(2, 2, b"".join(varint(t) for t in tags)) + field(3, 0, 3)
            f += field(4, 2, b"".join(varint(c) for c in cmds))
            out += field(2, 2, f)
    if not out:
        return None
    layer = field(15, 0, 2) + field(1, 2, b"buildings") + bytes(out)
    for k in keys:
        layer += field(3, 2, k.encode())
    for v in values:
        if isinstance(v, str):
            val = field(1, 2, v.encode())
        elif isinstance(v, float):
            val = varint((3 << 3) | 1) + struct.pack("<d", v)
        else:
            val = field(5, 0, v)
        layer += field(4, 2, val)
    layer += field(5, 0, extent)
    return field(3, 2, layer)


def write_tiles(buildings):
    folder = OUT / "buildings"
    # (emptied rather than removed: a server or shell sitting in it holds the folder itself on Windows)
    for old in folder.glob("*") if folder.exists() else []:
        shutil.rmtree(old)
    total = 0
    count = 0
    for z, (extent, simp, least, info) in ZOOMS.items():
        size = 2 * HALF / 2**z
        buffer = BUFFER * size
        tiles = defaultdict(list)
        for b in buildings:
            if b["foot"].area < least:
                continue
            for poly, h in b["parts"]:
                if poly.area < least / 3:  # (a detailed model's small roof pieces too)
                    continue
                g = poly.simplify(simp, preserve_topology=True) if simp else poly
                if g.is_empty:
                    continue
                pr = {"h": round(h, 1)}
                if info:
                    pr.update(b["info"])
                else:
                    pr["far"] = 1  # no click data here: the map doesn't open a panel from it
                minx, miny, maxx, maxy = g.bounds
                for tx in range(int((minx - buffer + HALF) // size), int((maxx + buffer + HALF) // size) + 1):
                    for ty in range(int((HALF - maxy - buffer) // size), int((HALF - miny + buffer) // size) + 1):
                        tiles[(tx, ty)].append((b["id"], g, pr))
        for (tx, ty), feats in tiles.items():
            x0 = tx * size - HALF
            y0 = HALF - ty * size
            clip = (x0 - buffer, y0 - size - buffer, x0 + size + buffer, y0 + buffer)
            clipped = []
            for fid, g, pr in feats:
                gx0, gy0, gx1, gy1 = g.bounds
                if gx0 < clip[0] or gy0 < clip[1] or gx1 > clip[2] or gy1 > clip[3]:
                    g = shapely.clip_by_rect(g, *clip)
                    if g.is_empty:
                        continue
                clipped.append((fid, g, pr))
            data = encode_tile(clipped, x0, y0, size, extent)
            if not data:
                continue
            path = folder / str(z) / str(tx) / f"{ty}.pbf"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            total += len(data)
            count += 1
        print(f"  zoom {z}: {len(tiles)} tiles")
    print(f"  {count} tiles, {total / 1e6:.1f} MB")


# ---------------------------------------------------------------- main


def main():
    t = time.time()
    unzip(SHP_ZIP, SHP_DIR)
    unzip(MP_ZIP, MP_DIR)
    print("ordinary buildings...")
    ordinary, tiles = read_ordinary()
    print(f"  {len(ordinary):,} buildings ({time.time() - t:.0f} s)")
    print("detailed models...")
    # (slow: kept in the cache while the way roofs are merged stays the same)
    cached = CACHE / f"massing-detailed-{STEP_M}-{LEAST_PART_M2}-{ROOF_COS}.pkl"
    if cached.exists():
        detailed = pickle.loads(cached.read_bytes())
    else:
        detailed = read_detailed(tiles)
        cached.write_bytes(pickle.dumps(detailed))
    print(f"  {len(detailed):,} models, {sum(len(p) for p in detailed.values()):,} roof parts ({time.time() - t:.0f} s)")

    # Ordinary buildings mostly under a detailed model are the same building: the model wins.
    det_feet = [shapely.union_all([p for p, _ in parts]) for parts in detailed.values()]
    tree = shapely.STRtree(det_feet)
    dropped = 0
    buildings = []
    for parts in ordinary.values():
        keep = []
        for p, h in parts:
            hits = tree.query(p, predicate="intersects")
            if len(hits) and sum(p.intersection(det_feet[i]).area for i in hits) > 0.5 * p.area:
                dropped += 1
                continue
            keep.append((p, h))
        if keep:
            buildings.append({"parts": keep})
    for parts, foot in zip(detailed.values(), det_feet):
        buildings.append({"parts": parts, "foot": foot})
    print(f"  {dropped:,} ordinary parts under detailed models dropped; {len(buildings):,} buildings")

    for i, b in enumerate(buildings):
        b["id"] = i + 1
        if "foot" not in b:
            b["foot"] = b["parts"][0][0] if len(b["parts"]) == 1 else shapely.union_all([p for p, _ in b["parts"]])
        b["h_round"] = round(max(h for _, h in b["parts"]), 1)
        b["info"] = {}
    feet = [b["foot"] for b in buildings]

    print("matching the simulation's buildings and OpenStreetMap's names...")
    sims = match(sim_points(), feet)
    by = defaultdict(list)
    for si, bi in enumerate(sims):
        if bi >= 0:
            by[bi].append(si)
    for bi, sis in by.items():
        buildings[bi]["info"]["s"] = ",".join(map(str, sis))
    print(f"  {int((sims >= 0).sum()):,} of {len(sims):,} simulation buildings matched")
    osm = osm_points()
    hits = match([(x, y) for x, y, _, _ in osm], feet)
    tags = defaultdict(list)
    for (x, y, kind, name), bi in zip(osm, hits):
        if bi >= 0:
            tags[bi].append((kind, name))
    named = 0
    for bi, ts in tags.items():
        info = buildings[bi]["info"]
        # The name, and what it is from the same entry: a hotel's point inside a school keeps neither's words on
        # the other. An amenity or shop says more than "building=retail".
        name, kind = next(((n, k) for k, n in ts if n), ("", ""))
        if not kind or kind.startswith("building="):
            kind = next((k for k, _ in ts if k and not k.startswith("building=")), "") if not name else kind
            kind = kind or next((k for k, _ in ts if k), "")
        if kind:
            info["k"] = kind
        if name:
            info["n"] = name
            named += 1
    print(f"  {named:,} named")

    print("tiles...")
    write_tiles(buildings)
    print(f"done in {time.time() - t:.0f} s")


if __name__ == "__main__":
    main()
