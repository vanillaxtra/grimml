"""Labelled recorded windows per module (via the repo's own training pipeline), scored with the published models."""
import sys, json, pickle
sys.path.insert(0, "C:/Users/Admin/Documents/grimml/training")
import numpy as np, pandas as pd, lightgbm as lgb
from grimml_train.modules import ModuleRegistry
from grimml_train.catalog import LabelRules
from grimml_train.train import DataOptions, prepare, _cheat_of
from grimml_train.catalog import LEGIT

M = "C:/Users/Admin/Documents/grimml/models"
man = {e["module"]: e for e in json.load(open(M + "/manifest.json"))["models"]}
reg = ModuleRegistry.load()
rules = LabelRules.load()
out = {}
for mod, e in man.items():
    spec = reg.get(mod)
    p = prepare(spec, DataOptions(), rules)
    meta = json.load(open(M + "/" + e["meta"]))
    feats = meta["features"]
    cheat = _cheat_of(p, spec, reg)
    legit = p.windows[p.windows["label"] == LEGIT]
    b = lgb.Booster(model_file=M + "/" + e["model"])
    keepcols = [c for c in ["mark_id", "block", "t_ms", "window_end_ms", "end_ms", "anon_player_id", "id_client",
                            "id_module", "attack_count", "event_count", "path"] if c in p.windows.columns]
    o = {}
    for name, df in [("cheat", cheat), ("legit", legit)]:
        x = df[feats].to_numpy(dtype=float)
        o[name] = df[keepcols].assign(score=b.predict(x)).reset_index(drop=True)
        o[name + "_X"] = df[[c for c in p.windows.columns if c in set(json.load(open(M + "/" + e["meta"]))["features"])
                             or c.startswith(("aim_", "grid_", "trig_", "click_", "flick_", "bt_", "yaw_", "pitch_",
                                              "cps", "speed_", "on_ground"))]].reset_index(drop=True)
    o["features"] = feats
    print(mod, "cols", keepcols, "cheat", len(cheat), "sessions", cheat["mark_id"].nunique(), "legit", len(legit),
          "blocks", legit["block"].nunique() if "block" in legit else "?")
    out[e["check"]] = o
pickle.dump(out, open(sys.argv[1], "wb"), protocol=4)
