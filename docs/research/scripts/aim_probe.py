"""Look for Aim Assist (especially ONLY_ON_ROTATE) signatures in the per-tick aim streams from aim_extract.py.

Per session (one player's ticks, deduplicated):
  err_ratio   median |aim error| while turning / while the mouse is still (assist only helps while turning)
  tow_away    mean turn speed toward the target / away from it, when off target
  lag         ticks of delay that best lines up the player's yaw with the bearing change the OPPONENT causes
  corr0/corr4 that correlation at 0-1 ticks and at 3-5 ticks (human reaction lives at 3-5 + ping)
  gain        how much of the opponent's sideways motion the yaw follows within 0-1 ticks (regression slope)
  react_med   median ticks from an opponent strafe reversal to the player's yaw reversing
  react_fast  share of those reactions in <= 2 ticks (under ~100 ms + ping; humans rarely)
"""
import math, pickle, sys
from collections import defaultdict
import numpy as np

D = pickle.load(open(sys.argv[1], "rb"))
S, ST = D["sessions"], D["streams"]


def wrap(a):
    return (a + 180.0) % 360.0 - 180.0


def bearing(px, pz, ox, oz):
    return math.degrees(math.atan2(-(ox - px), oz - pz))


def runs(rows):
    """Split into runs of consecutive ticks with the same opponent within 6 blocks."""
    cur, out = [], []
    for r in rows:
        ok = r[6] is not None and r[7] is not None and math.hypot(r[7], r[9]) / 1000 <= 6.0
        if ok and cur and r[0] == cur[-1][0] + 1 and r[6] == cur[-1][6]:
            cur.append(r)
            continue
        if len(cur) >= 20:
            out.append(cur)
        cur = [r] if ok else []
    if len(cur) >= 20:
        out.append(cur)
    return out


def probe(rows):
    turn_err, still_err, tow, away = [], [], [], []
    dy_all, om_all, react = [], [], []
    pings = []
    for run in runs(rows):
        n = len(run)
        px = np.array([r[3] for r in run]) / 1000
        pz = np.array([r[5] for r in run]) / 1000
        ox = px + np.array([r[7] for r in run]) / 1000
        oz = pz + np.array([r[9] for r in run]) / 1000
        yaw = np.array([r[1] for r in run])
        pings += [r[10] for r in run if r[10] is not None]
        tb = np.array([bearing(px[i], pz[i], ox[i], oz[i]) for i in range(n)])
        err = wrap(yaw - tb)
        dy = np.zeros(n)
        om = np.zeros(n)  # bearing change caused by the opponent's own movement (player held still)
        for i in range(1, n):
            dy[i] = wrap(yaw[i] - yaw[i - 1])
            om[i] = wrap(bearing(px[i - 1], pz[i - 1], ox[i], oz[i]) - bearing(px[i - 1], pz[i - 1], ox[i - 1], oz[i - 1]))
        half = np.degrees(np.arctan2(0.3, np.maximum(np.hypot(ox - px, oz - pz), 0.1)))
        for i in range(1, n):
            e = abs(err[i - 1])
            if e > 45:
                continue
            if abs(dy[i]) >= 0.3:
                turn_err.append(abs(err[i]))
            elif abs(dy[i]) < 0.01:
                still_err.append(abs(err[i]))
            if abs(dy[i]) > 0.05 and e > half[i - 1]:
                (tow if np.sign(dy[i]) == -np.sign(err[i - 1]) else away).append(abs(dy[i]))
        dy_all.append(dy[1:])
        om_all.append(om[1:])
        # strafe reversals of the opponent (2-tick smoothing), then ticks until the player's yaw follows
        oms = np.convolve(om, [0.5, 0.5], mode="same")
        dys = np.convolve(dy, [0.5, 0.5], mode="same")
        i = 3
        while i < n - 12:
            if abs(oms[i - 2]) > 1.0 and abs(oms[i + 1]) > 1.0 and np.sign(oms[i - 2]) != np.sign(oms[i + 1]) \
                    and abs(err[i]) < 30:
                new = np.sign(oms[i + 1])
                for k in range(0, 12):
                    if np.sign(dys[i + k]) == new and abs(dys[i + k]) > 0.3:
                        react.append(k)
                        break
                i += 6
            else:
                i += 1
    out = {"ticks": sum(len(a) for a in dy_all)}
    if out["ticks"] < 200:
        return None
    if len(turn_err) > 30 and len(still_err) > 30:
        out["err_ratio"] = np.median(turn_err) / max(np.median(still_err), 1e-3)
        out["still_frac"] = len(still_err) / (len(still_err) + len(turn_err))
    if len(tow) > 30 and len(away) > 30:
        out["tow_away"] = np.mean(tow) / np.mean(away)
    # lagged correlation between yaw change and opponent-caused bearing change, per run, pooled
    cs = {}
    for lag in range(0, 9):
        a = np.concatenate([o[: len(o) - lag] for o in om_all if len(o) > lag])
        b = np.concatenate([d[lag:] for d in dy_all if len(d) > lag])
        m = (np.abs(a) < 20) & (np.abs(b) < 40)
        if m.sum() > 50 and a[m].std() > 0 and b[m].std() > 0:
            cs[lag] = float(np.corrcoef(a[m], b[m])[0, 1])
    if cs:
        out["lag"] = max(cs, key=cs.get)
        out["corr0"] = max(cs.get(0, 0), cs.get(1, 0))
        out["corr4"] = max(cs.get(3, 0), cs.get(4, 0), cs.get(5, 0))
        a = np.concatenate(om_all)
        b = np.concatenate(dy_all)
        a1, b1 = a[:-1], b[1:]
        m = (np.abs(a1) < 20) & (np.abs(b1) < 40)
        out["gain"] = float(np.polyfit(a1[m], b1[m], 1)[0]) if m.sum() > 50 else np.nan
    if len(react) >= 8:
        out["react_n"] = len(react)
        out["react_med"] = float(np.median(react))
        out["react_fast"] = float(np.mean(np.asarray(react) <= 2))
    out["ping"] = float(np.median(pings)) if pings else np.nan
    return out


rows = []
best = {}
for (mark, player), r in ST.items():
    if mark not in S:
        continue
    if mark not in best or len(r) > len(ST[best[mark]]):
        best[mark] = (mark, player)
for mark, key in best.items():
    s = S[mark]
    p = probe(ST[key])
    if not p:
        continue
    if s["label"] == "LEGIT_CONFIRMED":
        g = "legit"
    elif s["module"] == "Aim Assist":
        g = "AA rotate-only" if "ONLY_ON_ROTATE:TRUE" in s["settings"] else "AA always"
    else:
        g = s["module"]
    rows.append((g, mark, s["client"], s["settings"][:60], p))

cols = ["ticks", "ping", "still_frac", "err_ratio", "tow_away", "lag", "corr0", "corr4", "gain", "react_n", "react_med", "react_fast"]
fmt = lambda v: "   -  " if v is None or (isinstance(v, float) and math.isnan(v)) else (f"{v:6.0f}" if abs(v) >= 100 else f"{v:6.2f}")
order = ["legit", "AA rotate-only", "AA always", "Silent Aim", "Kill Aura", "Triggerbot"]
for g in order:
    grp = [r for r in rows if r[0] == g]
    if not grp:
        continue
    print(f"\n== {g} ({len(grp)} sessions)")
    print(f"{'mark':10} {'client':9}" + "".join(f"{c:>11}" for c in cols[1:]))
    for _, mark, client, sett, p in sorted(grp, key=lambda r: r[1]):
        print(f"{mark:10} {client:9}" + "".join(f"{fmt(p.get(c)):>11}" for c in cols[1:]) + "  " + (sett if g.startswith("AA") else ""))
    meds = {c: np.nanmedian([r[4].get(c, np.nan) for r in grp]) for c in cols}
    print(f"{'MEDIAN':20}" + "".join(f"{fmt(meds[c]):>11}" for c in cols[1:]))

# how well each measurement alone separates rotate-only AA from legit (AUC, 0.5 = useless, 1/0 = perfect)
print("\nAUC vs legit (above 0.5: cheat higher, below 0.5: cheat lower)")
for target in ["AA rotate-only", "AA always", "Silent Aim", "Kill Aura"]:
    line = f"{target:16}"
    for c in cols[2:]:
        a = [r[4].get(c) for r in rows if r[0] == target and r[4].get(c) is not None and not math.isnan(r[4].get(c))]
        b = [r[4].get(c) for r in rows if r[0] == "legit" and r[4].get(c) is not None and not math.isnan(r[4].get(c))]
        if len(a) < 3 or len(b) < 3:
            line += f"{'-':>11}"
            continue
        auc = np.mean([(x > y) + 0.5 * (x == y) for x in a for y in b])
        line += f"{auc:11.2f}"
    print(line)
print(f"{'':16}" + "".join(f"{c:>11}" for c in cols[2:]))
