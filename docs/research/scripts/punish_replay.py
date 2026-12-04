"""Replay real-server telemetry and the labelled recordings through the live fight rule, weight every flagged fight
by how sure it was, and report how far each punishment group's violation count gets.

weight = min_w + (1 - min_w) * strength,  strength = (k/n - line) / (1 - line), clipped 0..1
(k flagged of n windows in the judged or early-alerted stretch).
Usage: python punish_replay.py <data.pkl> <recorded13.pkl> <scripts dir of the 2026-12-03 analysis>"""
import json, math, pickle, sys
from collections import defaultdict
import numpy as np, pandas as pd, lightgbm as lgb

sys.path.insert(0, sys.argv[3])
from common import load, wilson_low  # noqa: E402

M = "C:/Users/Admin/Documents/grimml/models"
OV, ZEND, ZEARLY, BLOCK, MINW, EARLYMIN = 4.0, 1.64, 3.0, 120, 20, 10
DECAY = 0.05  # per minute
GROUPS = {"kill-aura": ["MLKillAura"], "aim": ["MLAimAssist", "MLTriggerbot"], "silent-aim": ["MLSilentAim"],
          "triggerbot": ["MLTriggerbot"], "aim-assist": ["MLAimAssist"]}
MINWS = [1.0, 0.5, 0.35, 0.25]

man = {e["check"]: e for e in json.load(open(M + "/manifest.json"))["models"]}
meta = {c: json.load(open(M + "/" + e["meta"])) for c, e in man.items()}
LINE = {c: e["alert_share"] for c, e in man.items()}
THR = {c: meta[c]["window_threshold_fpr5"] for c in man}


def strength(k, n, line):
    """How far the fight's flagged share is above the alert line: 0 = on the line, 1 = every window flagged."""
    return min(1.0, max(0.0, (k / n - line) / (1 - line)))


def replay(groups_iter, line):
    """groups_iter yields (key, times, flags). Returns list of (key, t_alert, k, n)."""
    out = []
    for key, ts, fl in groups_iter:
        n = k = 0
        done = False
        for t, v in zip(ts, fl):
            n += 1
            k += int(v)
            if not done and n >= EARLYMIN and wilson_low(k / OV, n / OV, ZEARLY) >= line:
                done = True
                out.append((key, t, k, n))
            if n >= BLOCK:
                if not done and wilson_low(k / OV, n / OV, ZEND) >= line:
                    out.append((key, t, k, n))
                n = k = 0
                done = False
        if n >= MINW and not done and wilson_low(k / OV, n / OV, ZEND) >= line:
            out.append((key, ts[-1], k, n))
    return out


def max_vl(events, decay=DECAY):
    """events: list of (t_minutes, weight). Highest decayed count reached."""
    vl, last, best = 0.0, None, 0.0
    for t, w in sorted(events):
        if last is not None:
            vl = max(0.0, vl - (t - last) * decay)
        vl += w
        last = t
        best = max(best, vl)
    return best


# ---------------- real server ----------------
d, W, X = load(sys.argv[1])
names = d["names"]
idx = {n: i for i, n in enumerate(names)}
f = meta["MLTriggerbot"]["features"]
miss = [x for x in f if x not in idx]
if miss:
    print("triggerbot v13 features missing in telemetry:", miss)
    W["cur_MLTriggerbot"] = W["v12_MLTriggerbot"]
else:
    b = lgb.Booster(model_file=M + "/" + man["MLTriggerbot"]["model"])
    W["cur_MLTriggerbot"] = b.predict(X[:, [idx[x] for x in f]].astype(float))
for c in ["MLAimAssist", "MLSilentAim", "MLKillAura"]:
    W["cur_" + c] = W["v12_" + c]
W = W.sort_values(["g", "t"]).reset_index(drop=True)

real_alerts = {}
for c in man:
    flag = (W["cur_" + c].to_numpy() >= THR[c])
    g = W["g"].to_numpy()
    starts = np.r_[0, np.flatnonzero(g[1:] != g[:-1]) + 1, len(g)]
    p, t = W["p"].to_numpy(), W["t"].to_numpy()
    it = (((p[a]), t[a:b], flag[a:b]) for a, b in zip(starts[:-1], starts[1:]))
    real_alerts[c] = [(pl, tt / 60.0, k, n, strength(k, n, LINE[c])) for pl, tt, k, n in replay(it, LINE[c])]
    s = np.array([a[4] for a in real_alerts[c]])
    print(f"{c:13} real-server alerts {len(s):5}  players {len({a[0] for a in real_alerts[c]}):4}  "
          f"strength median {np.median(s):.2f}  share >= 0.5: {np.mean(s >= 0.5):.0%}")
players = W["p"].nunique()
print("players on the server:", players)

# ---------------- recordings ----------------
R = pickle.load(open(sys.argv[2], "rb"))
rec_alerts = {}
for c in man:
    o = R[c]
    for side in ["cheat", "legit"]:
        df = o[side].copy()
        tcol = "t_ms" if "t_ms" in df else "window_end_ms"
        df = df.sort_values(["mark_id", tcol])
        it = []
        for mark, g in df.groupby("mark_id"):
            tt = g[tcol].to_numpy() / 60000.0
            fl = g["score"].to_numpy() >= THR[c]
            # split on 20 s gaps (a fight ends)
            cut = np.r_[0, np.flatnonzero(np.diff(tt) > 20 / 60) + 1, len(tt)]
            for a, b in zip(cut[:-1], cut[1:]):
                it.append((mark, tt[a:b], fl[a:b]))
        rec_alerts[(c, side)] = [(m, tt, k, n, strength(k, n, LINE[c])) for m, tt, k, n in replay(iter(it), LINE[c])]
        s = np.array([a[4] for a in rec_alerts[(c, side)]]) if rec_alerts[(c, side)] else np.array([np.nan])
        sess = df["mark_id"].nunique()
        hit = len({a[0] for a in rec_alerts[(c, side)]})
        print(f"{c:13} recorded {side:5}: sessions {sess:3}, with an alert {hit:3}, alerts {len(rec_alerts[(c, side)]):4}, "
              f"strength median {np.nanmedian(s):.2f}, share >= 0.5: {np.nanmean(s >= 0.5):.0%}")

# ---------------- groups ----------------
print("\nHighest violation count per real player, by group and weakest-fight weight (top 12; then players at or over)")
for gname, checks in GROUPS.items():
    for mw in MINWS:
        ev = defaultdict(list)
        for c in checks:
            for pl, t, k, n, s in real_alerts[c]:
                ev[pl].append((t, mw + (1 - mw) * s))
        mx = sorted((max_vl(e) for e in ev.values()), reverse=True)
        counts = {th: sum(v >= th - 0.5 for v in mx) for th in [3, 4, 5, 6, 8, 10, 12, 15, 20]}
        print(f"  {gname:11} weakest {mw:4}: top " + " ".join(f"{v:4.1f}" for v in mx[:12]) +
              "  | >=" + " ".join(f"{th}:{n}" for th, n in counts.items()))
    # cheat: mean weight of a flagged fight in the recordings
    for mw in MINWS:
        ws = [mw + (1 - mw) * a[4] for c in checks for a in rec_alerts[(c, "cheat")]]
        print(f"      recorded cheat fights, weakest {mw}: mean weight {np.mean(ws):.2f}, "
              f"share at full weight (>=0.95) {np.mean(np.array(ws) >= 0.95):.0%}")

# ---------------- rule checks from live alerts ----------------
A = d["A"]
A = A[A.server.str.startswith("99e")]
RULE = {"macro": ["SwapOrder", "LungeRate", "LungeHold"], "aim-grid": ["AimGrid"]}
print("\nRule groups (1 per alert, live alerts):")
for gname, checks in RULE.items():
    ev = defaultdict(list)
    for r in A[A.check.isin(checks)].itertuples():
        ev[r.p].append((r.t / 60.0, 1.0))
    mx = sorted((max_vl(e) for e in ev.values()), reverse=True)
    print(f"  {gname:9}: players {len(mx)}, top " + " ".join(f"{v:4.1f}" for v in mx[:15]))

pickle.dump(dict(real=real_alerts, rec=rec_alerts), open("punish_alerts.pkl", "wb"))
