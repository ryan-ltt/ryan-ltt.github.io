"""Shared-track corridors: which lines run together, and in what order side by side (SPEC §9.3).

Lines of the same family (subway, LRT, streetcar, regional) that run within a few tens of metres of each other
in the same direction share a corridor. Every line is resampled every ~20 m; each sample either joins an
existing corridor point ("anchor") or creates one. A corridor point knows which lines pass through it, so each
line gets a **slot** there: its position across the bundle, from -(n-1)/2 to +(n-1)/2 line widths. The map
draws each line along the shared corridor geometry, offset by its slot.

Output per line: `pieces`, runs with a constant slot. Output per station: `markers`, one per corridor the
station sits on, giving the position, the track bearing and the slots of the lines that stop there.
"""

import math

STEP_M = 20
MATCH_M = {"regional": 90, "subway": 30, "lrt": 30, "streetcar": 18}
MIN_SHARED_RUN = 3
STICKY_M = 40  # metres of preference for staying on the same corridor
APPROACH_M = 300  # how far out a terminal approach's direction is measured
TERMINAL_CORE_M = 700  # around a terminal's platforms, lines join from up to its "match" distance
SPLIT_M = 25  # a branch line this far from the main centreline has split off
APPROACH_MATCH_M = 45  # further out on a terminal approach, tracks this close share a centreline
CENTRE_SMOOTH = 4  # corridor points each side when smoothing a terminal approach's centreline
BRANCH_BLEND_M = 200  # a branch centreline bends to meet the main one over this distance
SPLIT_HOLD = 10  # samples a branching line keeps its lane after leaving a terminal approach
GAP_FILL = 15  # samples: a line missing from a terminal approach for less than this is still in it
SMOOTH = 3  # samples each side when easing slot and position changes  # samples; shorter brushes with another line don't count as sharing
COS_PARALLEL = math.cos(math.radians(30))
COS_ALONGSIDE = math.cos(math.radians(10))  # near a terminal, close enough to parallel to join the centreline
REF_DIR = (math.cos(math.radians(20)), math.sin(math.radians(20)))  # corridors are oriented roughly east/north

LAT0 = 43.7
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540


def to_xy(c):
    return (c[0] * KX, c[1] * KY)


def to_lonlat(p):
    return [round(p[0] / KX, 5), round(p[1] / KY, 5)]


def densify(path):
    """Resample a [lon, lat] path every STEP_M metres; returns metric points and unit tangents."""
    pts = [to_xy(c) for c in path]
    out = [pts[0]]
    carry = 0.0
    for a, b in zip(pts, pts[1:]):
        seg = math.dist(a, b)
        if seg == 0:
            continue
        t = STEP_M - carry
        while t <= seg:
            f = t / seg
            out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
            t += STEP_M
        carry = seg - (t - STEP_M)
    if math.dist(out[-1], pts[-1]) > 1:
        out.append(pts[-1])
    tangents = []
    for i in range(len(out)):
        a = out[max(0, i - 1)]
        b = out[min(len(out) - 1, i + 1)]
        dx, dy = b[0] - a[0], b[1] - a[1]
        n = math.hypot(dx, dy) or 1
        tangents.append((dx / n, dy / n))
    return out, tangents


class Anchors:
    def __init__(self):
        self.xy = []
        self.tan = []
        self.lines = []  # ordered list of line ids per anchor
        self.family = []
        self.chain = []  # which run of corridor points this one belongs to
        self.side = []  # near a terminal: which approach this point is on, so the two sides don't mix
        self.grid = {}

    def add(self, p, t, family, chain, side=None):
        i = len(self.xy)
        self.xy.append(p)
        self.tan.append(t)
        self.lines.append([])
        self.family.append(family)
        self.chain.append(chain)
        self.side.append(side)
        self.grid.setdefault((int(p[0] // 50), int(p[1] // 50)), []).append(i)
        return i

    def match(self, p, t, family, max_m, prefer_chain=None, side=None):
        """Nearest parallel corridor point within max_m. Points on `prefer_chain` (the one the line was just
        on) win by STICKY_M, so a line doesn't flip between parallel corridors a few tracks apart."""
        gx, gy = int(p[0] // 50), int(p[1] // 50)
        best, bi = max_m, None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in self.grid.get((gx + dx, gy + dy), ()):
                    if self.family[i] != family or self.side[i] != side:
                        continue
                    if abs(t[0] * self.tan[i][0] + t[1] * self.tan[i][1]) < COS_PARALLEL:
                        continue
                    d = math.dist(p, self.xy[i])
                    if d > max_m:
                        continue
                    if prefer_chain is not None and self.chain[i] == prefer_chain:
                        d -= STICKY_M
                    if d < best:
                        best, bi = d, i
        return bi


def build_corridors(lines, stations, order, terminals=()):
    """Adds `pieces` to every line and `markers` to every station. `order`: line ids, left to right.

    `terminals`: [{"point": [lon, lat], "station": name, "lines": [...], "radius": m, "match": m}]. Near a
    terminal its lines join the shared corridor from further away, and each approach (east or west, say) forms
    its own bundle. The station gets one pill spanning every line that ends there.
    """
    rank = {lid: i for i, lid in enumerate(order)}
    anchors = Anchors()
    walks = {}  # line id -> list of paths, each a list of (anchor index, sign)

    for line in lines:
        fam = line["mode"]
        walks[line["id"]] = []
        for path in line["paths"]:
            pts, tans = densify(path)
            terms = [(to_xy(t["point"]), t["radius"], t["match"]) for t in terminals if line["id"] in t["lines"]]

            def reach(p):
                """Near the platforms, lines join from far apart; further out on the approach only tracks
                close together do, so a branch splits off where its track really does."""
                for c, r, m in terms:
                    d = math.dist(p, c)
                    if d <= TERMINAL_CORE_M:
                        return max(m, MATCH_M[fam])
                    if d <= r:
                        return min(APPROACH_MATCH_M, MATCH_M[fam])
                return MATCH_M[fam]

            def side_of(p):
                """(terminal, approach) for a point inside a terminal's radius. The approach is the direction the
                path leaves the terminal in (measured APPROACH_M out), rounded to 90° sectors."""
                for ti, (c, r, _) in enumerate(terms):
                    if math.dist(p, c) > r:
                        continue
                    hub_k = min(range(len(pts)), key=lambda k: math.dist(pts[k], c))
                    far = pts[-1] if math.dist(pts[-1], c) > math.dist(pts[0], c) else pts[0]
                    step = 1 if far is pts[-1] else -1
                    k = hub_k
                    while 0 <= k + step < len(pts) and math.dist(pts[k], c) < min(r, APPROACH_M):
                        k += step
                    ang = math.degrees(math.atan2(pts[k][1] - c[1], pts[k][0] - c[0]))
                    return (ti, round(ang / 90) % 4)
                return None

            sides = [side_of(p) for p in pts]
            matched, prev = [], None
            for p, t, sd in zip(pts, tans, sides):
                a = anchors.match(p, t, fam, reach(p), prefer_chain=None if prev is None else anchors.chain[prev],
                                  side=sd)
                matched.append(a)
                prev = a
            # Short matched runs are just brushes past another line: treat as unshared.
            i = 0
            while i < len(matched):
                if matched[i] is None:
                    i += 1
                    continue
                j = i
                while j < len(matched) and matched[j] is not None:
                    j += 1
                if j - i < MIN_SHARED_RUN:
                    for k in range(i, j):
                        matched[k] = None
                i = j
            # Unshared runs become new corridor points, oriented consistently per run.
            i = 0
            while i < len(matched):
                if matched[i] is not None:
                    i += 1
                    continue
                j = i
                while j < len(matched) and matched[j] is None and sides[j] == sides[i]:
                    j += 1
                vx, vy = pts[j - 1][0] - pts[i][0], pts[j - 1][1] - pts[i][1]
                flip = (vx * REF_DIR[0] + vy * REF_DIR[1]) < 0
                chain_id = len(anchors.xy)
                for k in range(i, j):
                    t = tans[k]
                    matched[k] = anchors.add(pts[k], (-t[0], -t[1]) if flip else t, fam, chain_id, sides[i])
                i = j
            walk = []
            for k, a in enumerate(matched):
                if line["id"] not in anchors.lines[a]:
                    anchors.lines[a].append(line["id"])
                at = anchors.tan[a]
                sign = 1 if tans[k][0] * at[0] + tans[k][1] * at[1] >= 0 else -1
                walk.append((a, sign, pts[k]))
            walks[line["id"]].append(walk)

    for lst in anchors.lines:
        lst.sort(key=lambda lid: rank[lid])

    # Each approach to a terminal bends in to meet the terminal point, easing to nothing at its radius, so
    # every bundle arrives centred on the station's pill.
    flipped = set()
    in_terminal = set()  # corridor points on a terminal approach: lines there are drawn right on them
    for ti, term in enumerate(terminals):
        c, r = to_xy(term["point"]), term["radius"]
        groups = {}
        for i, sd in enumerate(anchors.side):
            if sd is not None and sd[0] == ti:
                groups.setdefault(sd, []).append(i)
        for members in groups.values():
            # Centrelines per approach, heaviest first: the chain most lines use, then (for a branch that joins
            # partway, like Kitchener/Barrie at Bathurst) the next. Steps on lighter chains that run alongside
            # (a line's own track a few dozen metres off) move onto the heavier one, so bundles stay together;
            # steps still converging at an angle keep their own curve.
            weight = {}
            for i in members:
                weight[anchors.chain[i]] = weight.get(anchors.chain[i], 0) + len(anchors.lines[i])
            order_ = sorted(weight, key=lambda ch: -weight[ch])
            spines = []
            for rank_i, ch in enumerate(order_):
                spine = sorted(i for i in members if anchors.chain[i] == ch)
                lighter = {i for i in members if anchors.chain[i] in set(order_[rank_i + 1:])}
                for w in walks.values():
                    for walk in w:
                        for k, (an, sg, pp) in enumerate(walk):
                            if an not in lighter:
                                continue
                            to = min(spine, key=lambda i: math.dist(anchors.xy[i], pp))
                            if math.dist(anchors.xy[to], pp) > term["match"]:
                                continue  # really on another track
                            t0, t1 = anchors.tan[an], anchors.tan[to]
                            # Onto the main centreline only once nearly parallel (a junction keeps its curve);
                            # branch tracks converging gently onto a branch centreline do join it.
                            if abs(t0[0] * t1[0] + t0[1] * t1[1]) < (COS_ALONGSIDE if rank_i == 0 else COS_PARALLEL):
                                continue
                            walk[k] = (to, sg if t0[0] * t1[0] + t0[1] * t1[1] >= 0 else -sg, pp)
                spines.append(spine)
            # Lines branching off the main centreline onto the same branch all switch at one point (the
            # closest in any of them does), so they turn off together instead of fanning one by one.
            main_set = set(spines[0])
            ref_dir = anchors.tan[spines[0][0]]
            branch_of = {i: anchors.chain[i] for i in members if i not in main_set}
            switch_d, users = {}, {}
            for lid, w in walks.items():
                for walk in w:
                    for k in range(len(walk) - 1):
                        a0, a1 = walk[k][0], walk[k + 1][0]
                        for here, there in ((a0, a1), (a1, a0)):
                            if here in main_set and there in branch_of:
                                ch = branch_of[there]
                                switch_d[ch] = min(switch_d.get(ch, 1e18), math.dist(walk[k][2], c))
                                users.setdefault(ch, set()).add(lid)
            # Where a branch's tracks really part from the main line: the furthest-in point at which any of its
            # lines is more than SPLIT_M from the main centreline. Between there and where the branch's own
            # points start, it gets new points along its lead line's track.
            for ch in list(switch_d):
                for lid in sorted(users[ch], key=lambda l: rank[l]):
                    for walk in walks[lid]:
                        for an, _, pp in walk:
                            if (an in main_set and math.dist(pp, anchors.xy[an]) > SPLIT_M
                                    and math.dist(pp, c) > TERMINAL_CORE_M):  # platforms spread wide anyway
                                switch_d[ch] = min(switch_d[ch], math.dist(pp, c))
                lead = sorted(users[ch], key=lambda l: rank[l])[0]
                fam_ = anchors.family[spines[0][0]]
                for walk in walks[lead]:
                    gap = [(k, pp) for k, (an, _, pp) in enumerate(walk) if an in main_set and math.dist(pp, c) > switch_d[ch]]
                    for k, pp in gap:
                        k0, k1 = max(0, k - 1), min(len(walk) - 1, k + 1)
                        tx, ty = walk[k1][2][0] - walk[k0][2][0], walk[k1][2][1] - walk[k0][2][1]
                        nrm = math.hypot(tx, ty) or 1
                        t = (tx / nrm, ty / nrm)
                        if t[0] * ref_dir[0] + t[1] * ref_dir[1] < 0:
                            t = (-t[0], -t[1])
                        new = anchors.add(pp, t, fam_, ch, anchors.side[spines[0][0]])
                        branch_of[new] = ch
                        members.append(new)
                        next(sp for sp in spines if anchors.chain[sp[0]] == ch).append(new)
            # Order every centreline along the track (new points were added at the end).
            for sp in spines:
                sp.sort(key=lambda i: anchors.xy[i][0] * ref_dir[0] + anchors.xy[i][1] * ref_dir[1])
            for ch, d_sw in switch_d.items():
                branch = [i for i, b_ in branch_of.items() if b_ == ch]
                for lid in users[ch]:
                    for walk in walks[lid]:
                        for k, (an, sg, pp) in enumerate(walk):
                            d = math.dist(pp, c)
                            if an in main_set and d > d_sw:
                                to = min(branch, key=lambda i: math.dist(anchors.xy[i], pp))
                            elif branch_of.get(an) == ch and d < d_sw:
                                to = min(spines[0], key=lambda i: math.dist(anchors.xy[i], pp))
                            else:
                                continue
                            t0, t1 = anchors.tan[an], anchors.tan[to]
                            walk[k] = (to, sg if t0[0] * t1[0] + t0[1] * t1[1] >= 0 else -sg, pp)
            # Each centreline runs down the middle of the tracks it carries (not along whichever line happened
            # to create it), smoothed along its length, so a line peeling off leaves the others running straight.
            own = {}
            for w in walks.values():
                for walk in w:
                    for an, _, pp in walk:
                        own.setdefault(an, []).append(pp)
            for spine in spines:
                mid = [(sum(p_[0] for p_ in own[i]) / len(own[i]), sum(p_[1] for p_ in own[i]) / len(own[i]))
                       if i in own else anchors.xy[i] for i in spine]
                for n, i in enumerate(spine):
                    lo, hi = max(0, n - CENTRE_SMOOTH), min(len(spine), n + CENTRE_SMOOTH + 1)
                    anchors.xy[i] = (sum(q[0] for q in mid[lo:hi]) / (hi - lo), sum(q[1] for q in mid[lo:hi]) / (hi - lo))
            for ch, d_sw in switch_d.items():
                branch = [i for i, b_ in branch_of.items() if b_ == ch]
                # Bend the branch centreline so it meets the main one exactly at the switch, easing out over
                # BRANCH_BLEND_M, so lines switching there don't jump sideways.
                outer = [i for i in branch if math.dist(anchors.xy[i], c) >= d_sw] or branch
                j = min(outer, key=lambda i: math.dist(anchors.xy[i], c))
                t = min(spines[0], key=lambda i: math.dist(anchors.xy[i], anchors.xy[j]))
                ddx, ddy = anchors.xy[t][0] - anchors.xy[j][0], anchors.xy[t][1] - anchors.xy[j][1]
                jxy = anchors.xy[j]
                for i in branch:
                    wgt = max(0.0, 1 - math.dist(anchors.xy[i], jxy) / BRANCH_BLEND_M)
                    anchors.xy[i] = (anchors.xy[i][0] + ddx * wgt, anchors.xy[i][1] + ddy * wgt)
            # Who is on each centreline point, with short gaps filled so nobody flickers in and out (which would
            # shuffle everyone's slots).
            on = {i: set() for i in members}
            for lid, w in walks.items():
                for walk in w:
                    for an, _, _ in walk:
                        if an in on:
                            on[an].add(lid)
            for spine in spines:
                in_terminal.update(spine)
            mem = set(members)
            for spine in spines:
                pos = {i: n for n, i in enumerate(spine)}
                # Where a line moves between this centreline and another one on the approach (a branch
                # splitting off), keep its lane reserved a little past the split, so lines that split a few
                # metres apart don't reshuffle everyone's lanes one at a time.
                for lid, w in walks.items():
                    for walk in w:
                        for k in range(len(walk) - 1):
                            a0, a1 = walk[k][0], walk[k + 1][0]
                            for here, there, back in ((a0, a1, k - 1), (a1, a0, k + 2)):
                                if here in pos and there not in pos and there in mem and 0 <= back < len(walk):
                                    prev = walk[back][0]
                                    step = pos[here] - pos[prev] if prev in pos else 0
                                    step = (step > 0) - (step < 0)
                                    for n in range(1, SPLIT_HOLD + 1):
                                        j = pos[here] + step * n
                                        if step and 0 <= j < len(spine):
                                            on[spine[j]].add(lid)
                for lid in {l for i in spine for l in on[i]}:
                    idx = [pos[i] for i in spine if lid in on[i]]
                    for a_, b_ in zip(idx, idx[1:]):
                        if 1 < b_ - a_ <= GAP_FILL:
                            for n in range(a_ + 1, b_):
                                on[spine[n]].add(lid)
            for i in members:
                anchors.lines[i] = sorted(on[i], key=lambda lid: rank[lid])
            end = min(spines[0], key=lambda i: math.dist(anchors.xy[i], c))
            ref = anchors.tan[end]
            if ref[0] * REF_DIR[0] + ref[1] * REF_DIR[1] < 0:  # same orientation as the rest of the network
                ref = (-ref[0], -ref[1])
            for i in members:
                t = anchors.tan[i]
                if t[0] * ref[0] + t[1] * ref[1] < 0:  # all face the same way, so a slot means the same side
                    anchors.tan[i] = (-t[0], -t[1])
                    flipped.add(i)
            dx, dy = c[0] - anchors.xy[end][0], c[1] - anchors.xy[end][1]
            for i in members:
                w = max(0.0, 1 - math.dist(anchors.xy[i], c) / r)
                anchors.xy[i] = (anchors.xy[i][0] + dx * w, anchors.xy[i][1] + dy * w)

    if flipped:
        for w in walks.values():
            for walk in w:
                walk[:] = [(a, -sg if a in flipped else sg, p) for a, sg, p in walk]

    def slot_at(a, lid):
        lst = anchors.lines[a]
        return lst.index(lid) - (len(lst) - 1) / 2

    # Pieces: runs of constant slot, drawn on the corridor geometry. Where a line joins or leaves a corridor,
    # both its slot and its position (own track vs shared corridor) change; smoothing both over ~140 m turns
    # those steps into gentle ramps.
    for line in lines:
        pieces = []
        for walk in walks[line["id"]]:
            n = len(walk)
            slots = [slot_at(a, line["id"]) * sign for a, sign, _ in walk]
            disp = [(anchors.xy[a][0] - p[0], anchors.xy[a][1] - p[1]) for a, _, p in walk]
            sm_slots, sm_pts, exact = [], [], []
            for k in range(n):
                lo, hi = max(0, k - SMOOTH), min(n, k + SMOOTH + 1)
                sm = sum(slots[lo:hi]) / (hi - lo)
                sm_slots.append(round(sm * 8) / 8)
                dx = sum(d[0] for d in disp[lo:hi]) / (hi - lo)
                dy = sum(d[1] for d in disp[lo:hi]) / (hi - lo)
                p = walk[k][2]
                if all(walk[j][0] in in_terminal for j in range(lo, hi)):
                    sm_pts.append(anchors.xy[walk[k][0]])
                    exact.append(True)
                else:
                    sm_pts.append((p[0] + dx, p[1] + dy))
                    exact.append(False)
            # A piece breaks where the slot changes, and where drawing switches between exact corridor points
            # (left unsimplified, so neighbouring lines share every vertex and offset cleanly) and the rest.
            cur, coords = None, []
            for k in range(n):
                key = (sm_slots[k], exact[k])
                if cur is not None and key != cur:
                    coords.append(sm_pts[k])  # both pieces share this point, so they join up
                    if len(coords) >= 2:
                        pieces.append((cur, coords))
                    coords = []
                cur = key
                coords.append(sm_pts[k])
            if cur is not None and len(coords) >= 2:
                pieces.append((cur, coords))
        line["pieces"] = [{"slot": key[0], "coords": [to_lonlat(p) for p in (c if key[1] else simplify_xy(c, 2))]}
                          for key, c in pieces]

    # Station markers: one per corridor a station sits on. Greedily pick the nearby corridor point that
    # covers the most lines stopping here, so a wide terminal like Union gets as few markers as possible.
    line_by_id = {l["id"]: l for l in lines}
    on_line = {lid: {step[0] for walk in w for step in walk} for lid, w in walks.items()}
    for st in stations:
        sp = to_xy([st["lon"], st["lat"]])
        gx, gy = int(sp[0] // 50), int(sp[1] // 50)
        near = [a for dx in range(-4, 5) for dy in range(-4, 5) for a in anchors.grid.get((gx + dx, gy + dy), ())
                if math.dist(sp, anchors.xy[a]) <= 200]
        todo = list(st["lines"])
        markers = []
        while todo:
            best = None
            for a in near:
                covered = [lid for lid in todo if a in on_line[lid]]
                if not covered:
                    continue
                key = (len(covered), -math.dist(sp, anchors.xy[a]))
                if best is None or key > best[0]:
                    best = (key, a, covered)
            if best is None:  # station further than 200 m from its line: use the line's nearest point
                lid = todo[0]
                a = min(on_line[lid], key=lambda a: math.dist(sp, anchors.xy[a]))
                best = (None, a, [lid])
            _, a, covered = best
            markers.append({"anchor": a, "lines": covered})
            todo = [lid for lid in todo if lid not in covered]
        out = []
        for m in markers:
            a = m["anchor"]
            slots = [slot_at(a, lid) for lid in m["lines"]]
            tx, ty = anchors.tan[a]
            lon, lat = to_lonlat(anchors.xy[a])
            out.append({
                "lon": lon,
                "lat": lat,
                "bearing": round(math.degrees(math.atan2(tx, ty)) % 360, 1),
                "mode": line_by_id[m["lines"][0]]["mode"],
                "lines": m["lines"],
                "from": min(slots),
                "to": max(slots),
            })
        st["markers"] = out

    # Terminals: one pill across every line that ends there, from all approaches.
    for term in terminals:
        st = next((s_ for s_ in stations if s_["name"] == term["station"]), None)
        if st is None:
            continue
        c = to_xy(term["point"])
        ends = []
        for lid in term["lines"]:
            for walk in walks.get(lid, []):
                k = min(range(len(walk)), key=lambda k: math.dist(walk[k][2], c))
                if math.dist(walk[k][2], c) <= 150:
                    ends.append((lid, walk[k][0]))
                    break
        if not ends:
            continue
        ref = anchors.tan[ends[0][1]]
        lat_by_line = {}
        for lid, a in ends:
            t = anchors.tan[a]
            lat_by_line[lid] = slot_at(a, lid) * (1 if t[0] * ref[0] + t[1] * ref[1] >= 0 else -1)
        # The pill spans the widest approach; lines from either side meet it centred.
        per_side = {}
        for lid, a in ends:
            per_side.setdefault(anchors.side[a], set()).add(lid)
        widest = max(len(v) for v in per_side.values())
        half = (widest - 1) / 2
        lon, lat = to_lonlat(c)
        hub = {
            "lon": lon, "lat": lat,
            "bearing": round(math.degrees(math.atan2(ref[0], ref[1])) % 360, 1),
            "mode": line_by_id[ends[0][0]]["mode"],
            "lines": [lid for lid, _ in ends],
            "from": min(-half, *lat_by_line.values()), "to": max(half, *lat_by_line.values()),
        }
        rest = [m for m in st["markers"] if not set(m["lines"]) <= set(hub["lines"])]
        for m in rest:
            m["lines"] = [lid for lid in m["lines"] if lid not in hub["lines"]]
        st["markers"] = [hub] + [m for m in rest if m["lines"]]


def simplify_xy(pts, tol):
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        ax, ay = pts[i]
        bx, by = pts[j]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        best, idx = 0.0, -1
        for k in range(i + 1, j):
            px, py = pts[k]
            if L2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, idx = d, k
        if best > tol and idx > 0:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [p for p, k in zip(pts, keep) if k]
