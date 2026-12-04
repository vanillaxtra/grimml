"""Decode Aim Assist cheat sessions and legit sessions once; keep per-tick aim streams (deduplicated across the
overlapping windows) in a pickle for aim_probe.py."""
import csv, pickle, sys
from collections import defaultdict
from multiprocessing import Pool
from pathlib import Path

sys.path.insert(0, r"C:\Users\Admin\Documents\grimml\training")
from grimml_train.decode.window import decode_file  # noqa: E402

REC = Path(r"C:\Users\Admin\Documents\grimml\training\prestige temp test")
CSV = Path(r"C:\Users\Admin\Documents\grimml\training\config\sessions.csv")
OUT = Path(sys.argv[1])
MODULES = {"Aim Assist", "LEGIT", "Kill Aura", "Silent Aim", "Triggerbot"}


def load(path):
    try:
        d = decode_file(path)
    except Exception:
        return None
    w = d["window"]
    if (w.get("schema_version") or 0) < 4 or w.get("role") not in (1, 2):
        return None
    rows = []
    for f in d["frames"]:
        if f.get("yaw_exact") is None:
            continue
        rows.append((f["tick"], f["yaw_exact"], f["pitch_exact"], f["x_milli"], f["y_milli"], f["z_milli"],
                     f.get("opp_anon"), f.get("opp_dx_milli"), f.get("opp_dy_milli"), f.get("opp_dz_milli"),
                     f.get("ping_ms"), bool(f.get("sneak"))))
    return w["mark_id"], w.get("anon_player_id"), rows


def main():
    sessions = {}
    for r in csv.reader(l for l in CSV.open(encoding="utf-8") if not l.startswith("#") and l.strip()):
        if r[0] == "mark_id":
            continue
        if r[3] in MODULES and r[1] in ("CHEAT", "LEGIT_CONFIRMED"):
            sessions[r[0]] = {"label": r[1], "client": r[2], "module": r[3], "settings": r[4], "note": r[9] if len(r) > 9 else ""}
    files = [p for p in REC.iterdir() if p.suffix == ".gmlml" and any(m in p.name for m in sessions)]
    print(len(sessions), "sessions,", len(files), "files", flush=True)
    streams = defaultdict(dict)  # (mark, player) -> tick -> row
    with Pool() as pool:
        for i, res in enumerate(pool.imap_unordered(load, files, chunksize=32)):
            if res:
                mark, player, rows = res
                s = streams[(mark, player)]
                for row in rows:
                    s.setdefault(row[0], row)
            if i % 2000 == 0:
                print(i, flush=True)
    out = {k: sorted(v.values()) for k, v in streams.items()}
    pickle.dump({"sessions": sessions, "streams": out}, OUT.open("wb"))
    print("saved", len(out), "streams")


if __name__ == "__main__":
    main()
