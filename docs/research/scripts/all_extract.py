"""Decode every labelled schema-4 session once: per-tick frames and the gameplay events (attacks, swings, inputs,
sprint toggles, hotbar swaps, damage, knockback, use_item, digs, placements, grim flags), deduplicated across the
overlapping windows. Output: pickle {sessions, frames[(mark,player)] -> list, events[(mark,player)] -> list}."""
import csv, pickle, sys
from collections import defaultdict
from multiprocessing import Pool
from pathlib import Path

sys.path.insert(0, r"C:\Users\Admin\Documents\grimml\training")
from grimml_train.decode.window import decode_file  # noqa: E402

REC = Path(r"C:\Users\Admin\Documents\grimml\training\prestige temp test")
CSV = Path(r"C:\Users\Admin\Documents\grimml\training\config\sessions.csv")
OUT = Path(sys.argv[1])
KEEP = {"attack", "swing", "input", "move_state", "hotbar_swap", "damage", "knockback", "use_item", "break",
        "block_place", "grim_flag", "inventory_click"}
FF = ("tick", "client_tick", "yaw_exact", "pitch_exact", "x_milli", "y_milli", "z_milli", "on_ground", "input_w",
      "input_a", "input_s", "input_d", "jump", "sneak", "sprint", "held_slot", "held_cat", "opp_anon", "opp_dx_milli",
      "opp_dy_milli", "opp_dz_milli", "opp_state", "opp_hurt_ago_ms", "ping_ms", "max_gap_ms", "burst", "nearby_players")


def load(path):
    try:
        d = decode_file(path)
    except Exception:
        return None
    w = d["window"]
    if (w.get("schema_version") or 0) < 4 or w.get("role") not in (1, 2):
        return None
    fr = [tuple(f.get(k) for k in FF) for f in d["frames"] if f.get("yaw_exact") is not None]
    ev = [(e["tick"], e.get("nanos"), e["order_index"], e["event_type"], e.get("client_tick"),
           e.get("a"), e.get("b"), e.get("c"), e.get("d"), e.get("e"), e.get("f"), e.get("g"), e.get("h"), e.get("i"))
          for e in d["events"] if e["event_type"] in KEEP]
    return w["mark_id"], w.get("anon_player_id"), w.get("client_brand"), fr, ev


def main():
    sessions = {}
    for r in csv.reader(l for l in CSV.open(encoding="utf-8") if not l.startswith("#") and l.strip()):
        if r[0] == "mark_id":
            continue
        if r[1] in ("CHEAT", "LEGIT_CONFIRMED"):
            sessions[r[0]] = {"label": r[1], "client": r[2], "module": r[3], "settings": r[4],
                              "multi": r[8] if len(r) > 8 else "", "note": r[9] if len(r) > 9 else ""}
    files = [p for p in REC.iterdir() if p.suffix == ".gmlml" and p.name.split("_")[1] in sessions]
    print(len(sessions), "sessions,", len(files), "files", flush=True)
    frames, events, brand = defaultdict(dict), defaultdict(dict), {}
    with Pool() as pool:
        for i, res in enumerate(pool.imap_unordered(load, files, chunksize=32)):
            if res:
                mark, player, br, fr, ev = res
                k = (mark, player)
                brand[k] = br
                s = frames[k]
                for row in fr:
                    s.setdefault(row[0], row)
                e = events[k]
                for row in ev:
                    e.setdefault((row[0], row[1], row[2], row[3]), row)
            if i % 5000 == 0:
                print(i, flush=True)
    out = {"sessions": sessions, "fields": FF, "brand": brand,
           "frames": {k: sorted(v.values()) for k, v in frames.items()},
           "events": {k: sorted(v.values(), key=lambda r: (r[0], r[1] or 0, r[2])) for k, v in events.items()}}
    pickle.dump(out, OUT.open("wb"))
    print("saved", len(out["frames"]), "streams")


if __name__ == "__main__":
    main()
