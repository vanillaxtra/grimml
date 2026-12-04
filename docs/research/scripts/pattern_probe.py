"""Per-session simple signals for every client/module group vs legit, to look for tells easier than the ML models.
Input: all_streams.pkl from all_extract.py.  Output: per-group tables + a CSV of every session's signals."""
import csv, math, pickle, sys
from collections import defaultdict
import numpy as np

D = pickle.load(open(sys.argv[1], "rb"))
S, FF = D["sessions"], D["fields"]
FI = {k: i for i, k in enumerate(FF)}
EV_T, EV_N, EV_O, EV_TYPE, EV_CT = 0, 1, 2, 3, 4
EA, EB, EC, ED, EE, EF, EG, EH, EI = range(5, 14)


def wrap(a):
    return (a + 180.0) % 360.0 - 180.0


def ray_hits(eye, yaw, pitch, box, margin):
    """Slab test: does the look ray from eye hit the axis-aligned box (expanded by margin) within 6 blocks?"""
    yr, pr = math.radians(yaw), math.radians(pitch)
    d = (-math.sin(yr) * math.cos(pr), -math.sin(pr), math.cos(yr) * math.cos(pr))
    t0, t1 = 0.0, 6.0
    for k in range(3):
        lo, hi = box[k][0] - margin, box[k][1] + margin
        if abs(d[k]) < 1e-9:
            if eye[k] < lo or eye[k] > hi:
                return False
            continue
        a, b = (lo - eye[k]) / d[k], (hi - eye[k]) / d[k]
        if a > b:
            a, b = b, a
        t0, t1 = max(t0, a), min(t1, b)
        if t0 > t1:
            return False
    return True


def frac(n, d):
    return n / d if d >= 8 else np.nan


def probe(frames, events):
    F = {r[0]: r for r in frames}
    g = lambda r, k: r[FI[k]]
    out = {}
    ticks = sorted(F)
    # ---------------- rotation ----------------
    dy, dp, err_prev, err_now, opp_ok = [], [], [], [], []
    still_on = 0
    for i in range(1, len(ticks)):
        t0, t1 = ticks[i - 1], ticks[i]
        if t1 != t0 + 1:
            continue
        a, b = F[t0], F[t1]
        y0, y1 = g(a, "yaw_exact"), g(b, "yaw_exact")
        dy.append(wrap(y1 - y0))
        dp.append(g(b, "pitch_exact") - g(a, "pitch_exact"))
        ok = g(a, "opp_dx_milli") is not None and g(b, "opp_dx_milli") is not None
        if ok:
            ba = math.degrees(math.atan2(-g(a, "opp_dx_milli"), g(a, "opp_dz_milli")))
            bb = math.degrees(math.atan2(-g(b, "opp_dx_milli"), g(b, "opp_dz_milli")))
            dist = math.hypot(g(a, "opp_dx_milli"), g(a, "opp_dz_milli")) / 1000
            ok = dist <= 6
            err_prev.append(wrap(y0 - ba))
            err_now.append(wrap(y1 - bb))
        else:
            err_prev.append(np.nan)
            err_now.append(np.nan)
        opp_ok.append(ok)
    dy, dp = np.array(dy), np.array(dp)
    ep, en, ok = np.array(err_prev), np.array(err_now), np.array(opp_ok, bool)
    turning = np.abs(dy) > 1.0
    out["pitch_frozen"] = frac(np.sum(turning & (dp == 0)), np.sum(turning))
    nz = np.abs(dy) > 0.1
    same = nz[1:] & nz[:-1] & (np.abs(dy[1:] - dy[:-1]) < 1e-4)
    out["yaw_repeat"] = frac(np.sum(same), np.sum(nz[1:] & nz[:-1]))
    # easing: share of the previous aim error removed in one tick, while fighting and turning toward the target
    m = ok & (np.abs(ep) > 3) & (np.abs(ep) < 45) & (np.sign(dy) == -np.sign(ep)) & (np.abs(dy) > 0.3)
    f = -dy[m] / ep[m]
    f = f[(f > 0) & (f < 1.5)]
    if len(f) >= 30:
        med = np.median(f)
        out["ease_med"] = med
        out["ease_spread"] = np.median(np.abs(f - med)) / max(med, 1e-3)
    out["big_turn_rate"] = np.sum(np.abs(dy) > 40) / max(len(dy), 1) * 1200  # per minute
    out["fight_ticks"] = int(ok.sum())
    # ---------------- events ----------------
    by_ct = defaultdict(list)
    for e in events:
        ct = e[EV_CT] if e[EV_CT] else ("s", e[EV_T])
        by_ct[ct].append(e)
    attacks = [e for e in events if e[EV_TYPE] == "attack" and (e[EG] or 0) % 256 == 1]
    swings = [e for e in events if e[EV_TYPE] == "swing"]
    out["attacks"] = len(attacks)
    # swings that hit nothing (air swings), excluding ticks with digs, placements, item use
    air = noswing = sw_first = both = multi = swap_same = use_same = 0
    for ct, evs in by_ct.items():
        types = [e[EV_TYPE] for e in evs]
        n_att = sum(1 for e in evs if e[EV_TYPE] == "attack" and (e[EG] or 0) % 256 == 1)
        n_sw = types.count("swing")
        other = any(t in ("break", "block_place", "use_item") for t in types)
        if n_sw and not n_att and not any(t in ("attack", "break", "block_place", "use_item") for t in types):
            air += n_sw
        if n_att:
            if not n_sw:
                noswing += n_att
            else:
                both += 1
                fa = min((e[EV_N] or 0, e[EV_O]) for e in evs if e[EV_TYPE] == "attack")
                fs = min((e[EV_N] or 0, e[EV_O]) for e in evs if e[EV_TYPE] == "swing")
                sw_first += fs < fa
            if n_att > 1:
                multi += n_att
            swap_same += "hotbar_swap" in types
            use_same += "use_item" in types
    na = len(attacks)
    out["air_swing"] = frac(air, len(swings))
    # per-chunk air-swing share: chunks of 60 consecutive swings (about one fight's worth)
    seq = []
    for ct in sorted(by_ct, key=lambda c: c if isinstance(c, int) else -1):
        evs = by_ct[ct]
        types = [e[EV_TYPE] for e in evs]
        if any(t in ("break", "block_place", "use_item") for t in types):
            continue
        hit = any(e[EV_TYPE] == "attack" for e in evs)
        seq += [0 if hit else 1] * types.count("swing")
    ch = [np.mean(seq[i:i + 60]) for i in range(0, len(seq) - 59, 60)]
    if ch:
        out["air_chunk_min"], out["air_chunk_max"], out["air_chunks"] = min(ch), max(ch), len(ch)
    # per-chunk pitch-frozen share over 300 turning ticks
    tf = (dp[turning] == 0).astype(float)
    pc = [tf[i:i + 300].mean() for i in range(0, len(tf) - 299, 300)]
    if pc:
        out["pf_chunk_max"], out["pf_chunk_min"] = max(pc), min(pc)
    out["noswing_attack"] = frac(noswing, na)
    out["swing_before_attack"] = frac(sw_first, both)
    out["multi_attack_tick"] = frac(multi, na)
    out["swap_on_attack"] = frac(swap_same, na)
    out["use_on_attack"] = frac(use_same, na)
    # attack cooldown (server ticks since last swing / swap)
    cds = np.array([(e[EG] or 0) // 256 for e in attacks])
    if len(cds) >= 8:
        c = cds[cds >= 4]
        if len(c) >= 8:
            vals, cnt = np.unique(c, return_counts=True)
            out["cd_mode_share"] = cnt.max() / len(c)
            out["cd_cv"] = c.std() / c.mean()
            out["cd_median"] = float(np.median(c))
    out["hitpoint_sent"] = frac(sum(1 for e in attacks if (e[EH] or 0) != 0 or (e[EI] or 0) != 0), na)
    # keep-sprint: sprinting at the hit, is sprint dropped within 3 ticks?
    stops = sorted(e[EV_T] for e in events if e[EV_TYPE] == "move_state" and e[EA] == 2)
    sp_hits = kept = 0
    for e in attacks:
        fr = F.get(e[EV_T] - 1)
        if fr is None or not g(fr, "sprint"):
            continue
        sp_hits += 1
        if not any(e[EV_T] <= s <= e[EV_T] + 3 for s in stops):
            kept += 1
    out["sprint_kept"] = frac(kept, sp_hits)
    # aim at the hit: does the look ray hit the opponent box? where on the box? how far?
    miss = hits = 0
    hgt, lat, reach, react = [], [], [], []
    ground_y = None
    crit_tiny = air_hits = 0
    on_box = {}
    for t in ticks:
        r = F[t]
        if g(r, "opp_dx_milli") is None:
            continue
        px, py, pz = g(r, "x_milli") / 1000, g(r, "y_milli") / 1000, g(r, "z_milli") / 1000
        ox, oy, oz = px + g(r, "opp_dx_milli") / 1000, py + g(r, "opp_dy_milli") / 1000, px * 0 + pz + g(r, "opp_dz_milli") / 1000
        eye = (px, py + (1.27 if g(r, "sneak") else 1.62), pz)
        box = ((ox - 0.3, ox + 0.3), (oy, oy + 1.8), (oz - 0.3, oz + 0.3))
        on_box[t] = (ray_hits(eye, g(r, "yaw_exact"), g(r, "pitch_exact"), box, 0.0), eye, (ox, oy, oz))
    last_ground = {}
    gy = None
    for t in ticks:
        r = F[t]
        if g(r, "on_ground"):
            gy = g(r, "y_milli") / 1000
        last_ground[t] = gy
    for e in attacks:
        t = e[EV_T]
        if t not in on_box:
            continue
        hit, eye, (ox, oy, oz) = on_box[t]
        r = F[t]
        hits += 1
        miss += not ray_hits(eye, g(r, "yaw_exact"), g(r, "pitch_exact"),
                             ((ox - 0.3, ox + 0.3), (oy, oy + 1.8), (oz - 0.3, oz + 0.3)), 0.1)
        hd = math.hypot(ox - eye[0], oz - eye[2])
        reach.append(math.dist(eye, (min(max(eye[0], ox - .3), ox + .3), min(max(eye[1], oy), oy + 1.8),
                                     min(max(eye[2], oz - .3), oz + .3))))
        h = eye[1] - hd * math.tan(math.radians(g(r, "pitch_exact"))) - oy
        if -0.5 < h < 2.3:
            hgt.append(h)
        b = math.degrees(math.atan2(-(ox - eye[0]), oz - eye[2]))
        lat.append(hd * math.tan(math.radians(max(-80, min(80, wrap(g(r, "yaw_exact") - b))))))
        # reaction: ticks since the crosshair last came onto the box
        k = 0
        while k < 15 and on_box.get(t - k - 1, (False,))[0]:
            k += 1
        if on_box[t][0]:
            react.append(k)
        if not g(r, "on_ground") and last_ground.get(t) is not None:
            air_hits += 1
            if abs(g(r, "y_milli") / 1000 - last_ground[t]) < 0.15:
                crit_tiny += 1
    out["hit_off_box"] = frac(miss, hits)
    if len(hgt) >= 8:
        out["aim_height_sd"] = float(np.std(hgt))
        out["aim_height_med"] = float(np.median(hgt))
        out["eye_aim_frac"] = float(np.mean(np.abs(np.array(hgt) - 1.62) < 0.03))
    if len(lat) >= 8:
        out["aim_lat_sd"] = float(np.std(np.clip(lat, -1, 1)))
        out["aim_lat_med"] = float(np.median(np.clip(lat, -1, 1)))
    if len(reach) >= 8:
        out["reach_p95"] = float(np.percentile(reach, 95))
    if len(react) >= 8:
        react = np.array(react)
        out["react_le1"] = float(np.mean(react <= 1))
        out["react_med"] = float(np.median(react))
    out["crit_tiny"] = frac(crit_tiny, air_hits)
    # packet pacing
    bursts = [g(F[t], "burst") for t in ticks if g(F[t], "burst") is not None]
    gaps = [g(F[t], "max_gap_ms") for t in ticks if g(F[t], "max_gap_ms") is not None]
    if bursts:
        out["burst_mean"] = float(np.mean(bursts))
        out["gap_p95"] = float(np.percentile(gaps, 95))
    return out


def group_of(s):
    if s["label"] == "LEGIT_CONFIRMED":
        return "legit"
    mod = s["module"]
    if mod == "Aim Assist" and "ONLY_ON_ROTATE:TRUE" in s["settings"].upper():
        mod = "Aim Assist rotate-only"
    return f"{s['client'] or '?'} | {mod}"


best = {}
for k, fr in D["frames"].items():
    mark = k[0]
    if mark in S and (mark not in best or len(fr) > len(D["frames"][best[mark]])):
        best[mark] = k
rows = []
for mark, k in best.items():
    s = S[mark]
    if s["multi"].strip().lower() == "true":
        continue
    p = probe(D["frames"][k], D["events"].get(k, []))
    p["mark"], p["group"] = mark, group_of(s)
    p["opp"] = "bot" if "bot" in (s["note"] or "").lower() else "human"
    rows.append(p)

SIG = ["pitch_frozen", "yaw_repeat", "ease_med", "ease_spread", "big_turn_rate", "air_swing", "noswing_attack",
       "swing_before_attack", "multi_attack_tick", "swap_on_attack", "use_on_attack", "cd_mode_share", "cd_cv",
       "cd_median", "hitpoint_sent", "sprint_kept", "hit_off_box", "aim_height_sd", "aim_height_med", "eye_aim_frac", "air_chunk_min", "air_chunk_max", "pf_chunk_min", "pf_chunk_max", "aim_lat_sd",
       "aim_lat_med", "reach_p95", "react_le1", "react_med", "crit_tiny", "burst_mean", "gap_p95"]
with open(sys.argv[2], "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["mark", "group", "opp", "attacks", "fight_ticks"] + SIG)
    for r in sorted(rows, key=lambda r: (r["group"], r["mark"])):
        w.writerow([r["mark"], r["group"], r["opp"], r["attacks"], r["fight_ticks"]] +
                   [("" if r.get(c) is None or (isinstance(r.get(c), float) and math.isnan(r[c])) else f"{r[c]:.4g}") for c in SIG])

val = lambda r, c: r.get(c) if r.get(c) is not None and not (isinstance(r.get(c), float) and math.isnan(r[c])) else None
legit = [r for r in rows if r["group"] == "legit"]
legit_bot = [r for r in legit if r["opp"] == "bot"]
print(f"legit sessions: {len(legit)} ({len(legit_bot)} vs bot)\n")
print("LEGIT range per signal (min / p10 / median / p90 / max)")
for c in SIG:
    v = sorted(x for x in (val(r, c) for r in legit) if x is not None)
    if v:
        print(f"  {c:20} n={len(v):3}  {v[0]:8.3f} {np.percentile(v,10):8.3f} {np.median(v):8.3f} {np.percentile(v,90):8.3f} {v[-1]:8.3f}")


def auc(a, b):
    return float(np.mean([(x > y) + 0.5 * (x == y) for x in a for y in b]))


groups = sorted({r["group"] for r in rows} - {"legit"})
for gname in groups:
    grp = [r for r in rows if r["group"] == gname]
    print(f"\n==== {gname}  ({len(grp)} sessions: {', '.join(r['mark'] + '/' + r['opp'] for r in grp)})")
    res = []
    for c in SIG:
        a = [x for x in (val(r, c) for r in grp) if x is not None]
        b = [x for x in (val(r, c) for r in legit) if x is not None]
        bb = [x for x in (val(r, c) for r in legit_bot) if x is not None]
        if not a or len(b) < 5:
            continue
        A = auc(a, b)
        Ab = auc(a, bb) if len(bb) >= 4 else np.nan
        # clean-threshold share: cheat sessions beyond every legit session in the cheat's direction
        clean = np.mean([x > max(b) for x in a]) if A >= 0.5 else np.mean([x < min(b) for x in a])
        res.append((abs(A - 0.5), c, A, Ab, clean, np.median(a), np.median(b)))
    res.sort(reverse=True)
    print(f"  {'signal':20} {'AUC':>5} {'vsBot':>6} {'beyond':>7} {'cheat med':>10} {'legit med':>10}")
    for _, c, A, Ab, clean, ma, mb in res[:9]:
        print(f"  {c:20} {A:5.2f} {Ab:6.2f} {clean:7.0%} {ma:10.3f} {mb:10.3f}")
