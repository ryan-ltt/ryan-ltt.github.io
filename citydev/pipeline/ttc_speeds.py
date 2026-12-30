"""How fast the TTC schedules each route, by hour: from its GTFS (the TTC's open data schedules, stop_times.txt's distances
and times) to .cache/ttc-speeds.json: {route: {hour: [km, minutes]}} of a weekday's trips. For pace.mjs.

    python citydev/pipeline/ttc_speeds.py [folder or zip]
"""
import csv, io, json, os, sys, zipfile
from collections import defaultdict

here = os.path.dirname(os.path.abspath(__file__))
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '.cache', 'ttc-gtfs', 'opendata_ttc_schedules.zip')
Z = zipfile.ZipFile(src) if src.endswith('.zip') else None
read = lambda f: io.TextIOWrapper(Z.open(f), 'utf8') if Z else open(os.path.join(src, f), encoding='utf8')
minutes = lambda s: sum(int(x) * k for x, k in zip(s.split(':'), (60, 1, 1 / 60)))

routes = {r['route_id']: r['route_short_name'] for r in csv.DictReader(read('routes.txt'))}
trips = {r['trip_id']: routes[r['route_id']] for r in csv.DictReader(read('trips.txt')) if r['service_id'] == '1'}
runs = {}  # trip -> [leaves, arrives, km at the start, km at the end]
rows = csv.reader(read('stop_times.txt'))
next(rows)
for q in rows:
    if q[0] not in trips:
        continue
    d = float(q[-1] or 0)
    if q[0] in runs:
        runs[q[0]][1], runs[q[0]][3] = minutes(q[1]), d
    else:
        runs[q[0]] = [minutes(q[2]), 0, d, d]
out = defaultdict(lambda: defaultdict(lambda: [0, 0]))
for t, (a, b, d0, d1) in runs.items():
    if b > a:
        o = out[trips[t]][int((a + b) / 2 // 60) % 24]
        o[0] += d1 - d0
        o[1] += b - a
with open(os.path.join(here, '.cache', 'ttc-speeds.json'), 'w') as f:
    json.dump(out, f)
print(len(runs), 'trips,', len(out), 'routes')
