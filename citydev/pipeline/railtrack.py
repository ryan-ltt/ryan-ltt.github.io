"""Track under the inherited subway and LRT lines (SPEC §12.3 M5 stage 1b): lines run over track.

Each line's service path is cut into stretches between its stations. Along a stretch, every 20 m, the OSM
subway / light_rail ways within MATCH_M running the same way as the line give the grade there (tunnel: tunnel=yes
or building_passage, or a layer below 0 with no bridge; elevated: bridge=yes or viaduct; else surface, which
includes open cuts) and the number of tracks (those ways, counted once each). Grade runs shorter than MIN_RUN_M
join their neighbours; a stretch's track count is its most common one.

Output (`track.json`): {lines: {lineId: [{from, to, m0, m1, grades: [[m0, m1, grade]], tracks}]}} with metres
along the line's first service path, stretches in path order, `from` and `to` station ids.
"""

import math
from collections import Counter, defaultdict

STEP_M = 20
MATCH_M = 15  # an OSM track this close to the line's path is under it
ALIGN = math.cos(math.radians(30))  # and runs within 30° of it
MIN_RUN_M = 60
GRID_M = 100
MODES = {"subway": "subway", "lrt": "light_rail"}


def grade_of(tags):
    tunnel = tags.get("tunnel")
    bridge = tags.get("bridge")
    try:
        layer = int(tags.get("layer", "0"))
    except ValueError:
        layer = 0
    if bridge in ("yes", "viaduct"):
        return "elevated"
    if tunnel in ("yes", "building_passage") or layer < 0:
        return "tunnel"
    return "surface"


def build_track(raw, rail, to_xy):
    # Every OSM subway and light-rail way's segments, in a grid.
    grid = defaultdict(list)
    ways = []
    for el in raw["elements"]:
        tags = el.get("tags", {})
        if tags.get("railway") not in MODES.values() or not el.get("geometry"):
            continue
        k = len(ways)
        ways.append((tags["railway"], grade_of(tags)))
        pts = [to_xy(p["lon"], p["lat"]) for p in el["geometry"]]
        for a, b in zip(pts, pts[1:]):
            for gx in range(int(min(a[0], b[0]) // GRID_M) - 1, int(max(a[0], b[0]) // GRID_M) + 2):
                for gy in range(int(min(a[1], b[1]) // GRID_M) - 1, int(max(a[1], b[1]) // GRID_M) + 2):
                    grid[(gx, gy)].append((k, a, b))

    def under(p, d, railway):
        """Grades and ids of the matching ways near p heading along d."""
        found = {}
        for k, a, b in grid.get((int(p[0] // GRID_M), int(p[1] // GRID_M)), ()):
            if k in found or ways[k][0] != railway:
                continue
            dx, dy = b[0] - a[0], b[1] - a[1]
            l2 = dx * dx + dy * dy
            if l2 == 0:
                continue
            t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
            dist = math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
            if dist > MATCH_M or abs((dx * d[0] + dy * d[1]) / math.sqrt(l2)) < ALIGN:
                continue
            found[k] = (dist, ways[k][1])
        return found

    out = {}
    unmatched = 0
    samples = 0
    counts = Counter()
    for line in rail["lines"]:
        railway = MODES.get(line["mode"])
        if not railway:
            continue
        sv = line["services"][0]
        pts = [to_xy(*c) for c in sv["path"]]
        cum = [0.0]
        for a, b in zip(pts, pts[1:]):
            cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        # Samples every STEP_M: grade of the nearest matching way, and how many ways (tracks) there are.
        grade_at, tracks_at = [], []
        i = 0
        m = 0.0
        last = "surface"
        while m <= cum[-1]:
            while i < len(pts) - 2 and cum[i + 1] < m:
                i += 1
            seg = cum[i + 1] - cum[i] or 1
            f = (m - cum[i]) / seg
            p = (pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f)
            d = ((pts[i + 1][0] - pts[i][0]) / seg, (pts[i + 1][1] - pts[i][1]) / seg)
            found = under(p, d, railway)
            samples += 1
            if found:
                last = min(found.values())[1]
                tracks_at.append(len(found))
            else:
                unmatched += 1
                tracks_at.append(0)
            grade_at.append(last)
            m += STEP_M
        # Grade runs, the short ones joined to their neighbours.
        runs = []
        for k, g in enumerate(grade_at):
            if runs and runs[-1][2] == g:
                runs[-1][1] = (k + 1) * STEP_M
            else:
                runs.append([k * STEP_M, (k + 1) * STEP_M, g])
        changed = True
        while changed and len(runs) > 1:
            changed = False
            for k, r in enumerate(runs):
                if r[1] - r[0] < MIN_RUN_M:
                    j = k - 1 if k > 0 and (k == len(runs) - 1 or runs[k - 1][1] - runs[k - 1][0] >= runs[k + 1][1] - runs[k + 1][0]) else k + 1
                    lo, hi = min(r[0], runs[j][0]), max(r[1], runs[j][1])
                    runs[j][0], runs[j][1] = lo, hi
                    del runs[k]
                    changed = True
                    break
            merged = []
            for r in runs:
                if merged and merged[-1][2] == r[2]:
                    merged[-1][1] = r[1]
                else:
                    merged.append(r)
            runs = merged
        runs[-1][1] = cum[-1]
        # Stretches between consecutive stations.
        stops = sv["stops"]
        stretches = []
        for (a, ma), (b, mb) in zip(stops, stops[1:]):
            lo, hi = min(ma, mb), max(ma, mb)
            gr = [[max(lo, r[0]), min(hi, r[1]), r[2]] for r in runs if r[1] > lo and r[0] < hi]
            ks = range(int(lo // STEP_M), min(len(tracks_at), int(hi // STEP_M) + 1))
            tc = Counter(tracks_at[k] for k in ks if tracks_at[k] > 0)
            tracks = min(4, max(1, tc.most_common(1)[0][0])) if tc else 2
            stretches.append({"from": a, "to": b, "m0": round(lo), "m1": round(hi),
                              "grades": [[round(x), round(y), g] for x, y, g in gr], "tracks": tracks})
            for x, y, g in gr:
                counts[g] += y - x
        out[line["id"]] = stretches
    km = {g: round(v / 1000, 1) for g, v in counts.items()}
    summary = f"{len(out)} lines, {sum(len(v) for v in out.values())} stretches; km by grade {km}; " \
              f"{unmatched}/{samples} samples with no OSM track under them"
    return {"lines": out}, summary
