import pickle, sys
from multiprocessing import Pool
sys.path.insert(0, r"C:\Users\Admin\Documents\grimml\training")
from grimml_train.decode.window import decode_file
def ep(p):
    try: return p, decode_file(p)["window"]["epoch_ms"]
    except Exception: return p, None
if __name__ == "__main__":
    R = pickle.load(open("recorded13.pkl", "rb"))
    paths = sorted({p for c in R for s in ("cheat", "legit") for p in R[c][s]["path"]})
    print(len(paths), flush=True)
    with Pool() as pool: out = dict(pool.imap_unordered(ep, paths, chunksize=64))
    for c in R:
        for s in ("cheat", "legit"):
            R[c][s]["t_ms"] = R[c][s]["path"].map(out)
    pickle.dump(R, open("recorded13.pkl", "wb"), protocol=4)
    print("done", sum(v is None for v in out.values()), "missing")
