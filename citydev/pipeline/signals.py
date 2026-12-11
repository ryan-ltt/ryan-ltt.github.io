"""Traffic signals for buses and streetcars in traffic (SPEC §12.2 M4 stage 7).

OSM nodes tagged highway=traffic_signals (and crossing=traffic_signals) inside the city, matched onto the street
graph in streets.json: a signal on an intersection node is that node; one partway along a street (a pedestrian
crossing, or a signal tagged on the approach) is the edge and metres along it from its first node. Signals within
CLUSTER_M of each other are one intersection (a divided road crosses it twice) and share their timing; a cluster
with no signal on an intersection node is a pedestrian crossing.

Output (`signals.json`): nodes (street node per signal, or -1), edges and at (edge and metres from its a end for
the others, else -1 and 0), cluster (per signal), ped (per cluster, 1 = pedestrian crossing).
"""

import math
from collections import defaultdict

QUERY = """
[out:json][timeout:300];
area(3600{rel})->.city;
(
  node["highway"="traffic_signals"](area.city);
  node["crossing"="traffic_signals"](area.city);
);
out body;
"""

SNAP_M = 6  # a signal off the graph nodes must be this close to a street
CLUSTER_M = 40  # signals this close together are one intersection
GRID_M = 100


def build_signals(raw, streets, to_xy):
    nodes = streets["nodes"]
    n_nodes = len(nodes) // 2
    xy = [to_xy(nodes[2 * i] / 1e5, nodes[2 * i + 1] / 1e5) for i in range(n_nodes)]
    at_node = {(nodes[2 * i], nodes[2 * i + 1]): i for i in range(n_nodes)}
    E = streets["edges"]
    cls_trail = streets["classes"].index("trail")

    # Each drivable edge's polyline, and a grid of its segments.
    grid = defaultdict(list)
    polylines = []
    for k in range(len(E["a"])):
        if E["cls"][k] == cls_trail:
            polylines.append(None)
            continue
        a, b = E["a"][k], E["b"][k]
        pts = [(nodes[2 * a], nodes[2 * a + 1])]
        g = streets["geom"][k]
        for j in range(0, len(g), 2):
            pts.append((pts[-1][0] + g[j], pts[-1][1] + g[j + 1]))
        pts.append((nodes[2 * b], nodes[2 * b + 1]))
        line = [to_xy(x / 1e5, y / 1e5) for x, y in pts]
        polylines.append(line)
        for j in range(len(line) - 1):
            (x0, y0), (x1, y1) = line[j], line[j + 1]
            for gx in range(int(min(x0, x1) // GRID_M), int(max(x0, x1) // GRID_M) + 1):
                for gy in range(int(min(y0, y1) // GRID_M), int(max(y0, y1) // GRID_M) + 1):
                    grid[(gx, gy)].append((k, j))

    def snap(x, y):
        best = None
        for k, j in grid.get((int(x // GRID_M), int(y // GRID_M)), ()):
            line = polylines[k]
            (x0, y0), (x1, y1) = line[j], line[j + 1]
            dx, dy = x1 - x0, y1 - y0
            L2 = dx * dx + dy * dy
            t = 0 if L2 == 0 else max(0, min(1, ((x - x0) * dx + (y - y0) * dy) / L2))
            d = math.hypot(x0 + t * dx - x, y0 + t * dy - y)
            if d <= SNAP_M and (best is None or d < best[0]):
                along = sum(math.dist(line[i], line[i + 1]) for i in range(j)) + t * math.sqrt(L2)
                best = (d, k, along)
        return best

    out_nodes, out_edges, out_at, pos = [], [], [], []
    seen = set()
    unmatched = 0
    for e in raw["elements"]:
        if e["type"] != "node":
            continue
        q = (round(e["lon"] * 1e5), round(e["lat"] * 1e5))
        x, y = to_xy(e["lon"], e["lat"])
        if q in at_node:
            n = at_node[q]
            if ("n", n) in seen:
                continue
            seen.add(("n", n))
            out_nodes.append(n), out_edges.append(-1), out_at.append(0)
        else:
            hit = snap(x, y)
            if not hit:
                unmatched += 1
                continue
            _, k, along = hit
            key = ("e", k, round(along))
            if key in seen:
                continue
            seen.add(key)
            out_nodes.append(-1), out_edges.append(k), out_at.append(round(along, 1))
        pos.append((x, y))

    # Clusters: union signals within CLUSTER_M.
    parent = list(range(len(pos)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    cell = defaultdict(list)
    for i, (x, y) in enumerate(pos):
        cell[(int(x // CLUSTER_M), int(y // CLUSTER_M))].append(i)
    for i, (x, y) in enumerate(pos):
        cx, cy = int(x // CLUSTER_M), int(y // CLUSTER_M)
        for gx in (cx - 1, cx, cx + 1):
            for gy in (cy - 1, cy, cy + 1):
                for j in cell.get((gx, gy), ()):
                    if j > i and math.dist(pos[i], pos[j]) <= CLUSTER_M:
                        parent[find(i)] = find(j)
    ids = {}
    cluster = [ids.setdefault(find(i), len(ids)) for i in range(len(pos))]
    ped = [1] * len(ids)
    for i, c in enumerate(cluster):
        if out_nodes[i] >= 0:
            ped[c] = 0
    out = {"nodes": out_nodes, "edges": out_edges, "at": out_at, "cluster": cluster, "ped": ped}
    summary = (f"{len(pos)} signals matched ({unmatched} off the streets), {len(ids)} intersections, "
               f"{sum(ped)} pedestrian crossings")
    return out, summary
