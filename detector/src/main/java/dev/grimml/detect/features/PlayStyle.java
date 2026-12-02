package dev.grimml.detect.features;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Play-style numbers for the profile pages (telemetry only, never a model input).
 *
 * Windows overlap (an 8 s window every 2 s), so everything here is a sum and a count of things that ended after
 * fromTick, the newest tick the player's previous window already covered. Added up over windows each thing counts
 * once. The receiver divides the sums by their counts.
 *
 * Mouse sensitivity is the exception: it is one estimate per window, from the whole window.
 *
 * Left / right and clockwise are as seen by the attacker / from above (north up).
 */
public final class PlayStyle {

    public static final int TS_BINS = 10;   // turn speed: <0.1, 0.1-0.2, ... doubling, 25.6+ degrees a tick
    public static final int GAP_BINS = 20;  // click gaps: 25 ms bins, 0-500 ms
    private static final long NONE = Long.MIN_VALUE;
    private static final double FLICK_SPEED = 4.0, FLICK_FROM = 12.0, ON = 3.0;

    /** What one window adds. x holds sums and counts by name; arrays are histograms; sens is NaN when unsure. */
    public static final class Result {
        public final Map<String, Double> x = new LinkedHashMap<>();
        public final int[] ts = new int[TS_BINS], gl = new int[GAP_BINS], gr = new int[GAP_BINS], hb = new int[9];
        public final int[] layout = new int[9];
        public double sens = Double.NaN, sensFit = Double.NaN;

        void add(String k, double v) {
            if (Double.isFinite(v) && v != 0) {
                x.merge(k, v, Double::sum);
            }
        }
    }

    private final Window4 w;
    private final int from, to;
    private final Result r = new Result();
    private final double[] dyaw, err;
    private final boolean[] hasD;

    private PlayStyle(Window4 w, int fromTick) {
        this.w = w;
        this.from = fromTick;
        this.to = w.n > 0 ? w.tick[w.n - 1] : Integer.MIN_VALUE;
        dyaw = new double[w.n];
        err = new double[w.n];
        hasD = new boolean[w.n];
        for (int i = 0; i < w.n; i++) {
            err[i] = errYaw(i);
            if (i > 0 && w.hasRot[i] && w.hasRot[i - 1] && w.tick[i] - w.tick[i - 1] <= 2) {
                hasD[i] = true;
                dyaw[i] = Schema4Features.wrap((double) w.yawExact[i] - w.yawExact[i - 1]);
            }
        }
    }

    public static Result compute(Window4 w, int fromTick) {
        PlayStyle p = new PlayStyle(w, fromTick);
        p.sensitivity();
        p.aim();
        p.reaction();
        p.movement();
        p.events();
        p.clicks();
        System.arraycopy(w.layout, 0, p.r.layout, 0, 9);
        return p.r;
    }

    private boolean isNew(int tick) {
        return tick > from && tick <= to;
    }

    // yaw error to the opponent (degrees, + = crosshair right of them), NaN without one within 6 blocks
    private double errYaw(int i) {
        if (!w.hasOpp[i] || !w.hasRot[i]) {
            return Double.NaN;
        }
        double dx = w.oppDx[i] / 1000.0, dz = w.oppDz[i] / 1000.0;
        double h = Math.hypot(dx, dz);
        if (h < 0.3 || h > 6.0) {
            return Double.NaN;
        }
        return Schema4Features.wrap((double) w.yawExact[i] - Math.toDegrees(Math.atan2(-dx, dz)));
    }

    private double horiz(int i) {
        return Math.hypot(w.oppDx[i] / 1000.0, w.oppDz[i] / 1000.0);
    }

    // the last frame at or before tick, -1 if none
    private int frameAt(int tick) {
        int lo = 0, hi = w.n - 1, best = -1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            if (w.tick[mid] <= tick) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return best;
    }

    // ---------------------------------------------------------------- sensitivity

    // Every turn is a whole number of mouse counts times one step: step = 1.2 * (0.6 * s + 0.2)^3 degrees for the
    // sensitivity slider s (0..1, shown as 0..200%). The step is the common divisor of the pitch changes. OS or driver
    // acceleration changes how many counts a hand movement gives, not the step, so it does not hide it.
    static double sensFromStep(double step) {
        return (Math.cbrt(step / 1.2) - 0.2) / 0.6 * 200.0;
    }

    static double stepFromSens(double pct) {
        double d = pct / 200.0 * 0.6 + 0.2;
        return 1.2 * d * d * d;
    }

    private void sensitivity() {
        List<Double> d = new ArrayList<>();
        for (int i = 1; i < w.n; i++) {
            if (!w.hasRot[i] || !w.hasRot[i - 1] || Math.abs(w.pitchExact[i]) > 89 || Math.abs(w.pitchExact[i - 1]) > 89) {
                continue;
            }
            double v = Math.abs((double) w.pitchExact[i] - w.pitchExact[i - 1]);
            if (v > 0.001 && v < 30) {
                d.add(v);
            }
        }
        if (d.size() < 20) {
            return;
        }
        double lo = stepFromSens(0) * 0.95, hi = stepFromSens(200) * 1.05;
        List<Double> g = new ArrayList<>();
        for (int i = 1; i < d.size(); i++) {
            double v = gcd(d.get(i), d.get(i - 1));
            if (v >= lo && v <= hi) {
                g.add(v);
            }
        }
        if (g.size() < 10) {
            return;
        }
        double[] a = g.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        double step = a[a.length / 2];
        int on = 0;
        for (double v : d) {
            double k = v / step;
            if (Math.round(k) >= 1 && Math.abs(k - Math.round(k)) < 0.05) {
                on++;
            }
        }
        r.sensFit = (double) on / d.size();
        if (r.sensFit >= 0.6) {
            r.sens = sensFromStep(step);
        }
    }

    // greatest common divisor of two turns, allowing for float rounding
    static double gcd(double a, double b) {
        if (a < b) {
            double t = a;
            a = b;
            b = t;
        }
        double tol = 2e-4;
        for (int k = 0; k < 64 && b > tol; k++) {
            double t = a % b;
            if (b - t < tol) {
                t = 0;
            }
            a = b;
            b = t;
        }
        return a;
    }

    // ---------------------------------------------------------------- aim

    private void aim() {
        // turn speed while near an opponent
        for (int i = 0; i < w.n; i++) {
            if (hasD[i] && w.hasOpp[i] && isNew(w.tick[i])) {
                double s = Math.abs(dyaw[i]);
                r.ts[s < 0.1 ? 0 : Math.min(TS_BINS - 1, 1 + (int) Math.floor(Math.log(s / 0.1) / Math.log(2)))]++;
            }
        }
        // flicks: a fast turn (4+ degrees a tick) toward an opponent 12+ degrees off; where it stops
        for (int i = 1; i < w.n; i++) {
            if (!hasD[i] || Math.abs(dyaw[i]) < FLICK_SPEED || (hasD[i - 1] && Math.abs(dyaw[i - 1]) >= FLICK_SPEED
                    && Math.signum(dyaw[i - 1]) == Math.signum(dyaw[i]))) {
                continue; // not the start of a run
            }
            double e0 = err[i - 1];
            if (Double.isNaN(e0) || Math.abs(e0) < FLICK_FROM || Math.signum(dyaw[i]) == Math.signum(e0)) {
                continue; // not toward the opponent
            }
            int k = i;
            while (k + 1 < w.n && hasD[k + 1] && Math.abs(dyaw[k + 1]) >= FLICK_SPEED
                    && Math.signum(dyaw[k + 1]) == Math.signum(dyaw[i])) {
                k++;
            }
            double e1 = err[k];
            if (Double.isNaN(e1) || !isNew(w.tick[k])) {
                continue;
            }
            double past = -Math.signum(e0) * e1; // + past the opponent, - short of them (degrees)
            r.add("flkN", 1);
            r.add("flkEnd", past);
            r.add(past > 1 ? "flkOver" : past < -1 ? "flkUnder" : "flkOn", 1);
        }
        // jitter: change of turn speed while on or near the opponent; micro-corrections after landing on them
        for (int i = 2; i < w.n; i++) {
            if (hasD[i] && hasD[i - 1] && Math.abs(err[i]) < 20 && isNew(w.tick[i])) {
                r.add("jitS", Math.abs(dyaw[i] - dyaw[i - 1]));
                r.add("jitN", 1);
            }
            if (Math.abs(err[i - 1]) > ON && Math.abs(err[i]) <= ON && isNew(w.tick[i])) {
                int flips = 0, last = 0;
                for (int k = i + 1; k < Math.min(w.n, i + 11); k++) {
                    if (!hasD[k] || Math.abs(dyaw[k]) < 0.05) {
                        continue;
                    }
                    int sg = dyaw[k] > 0 ? 1 : -1;
                    if (last != 0 && sg != last) {
                        flips++;
                    }
                    last = sg;
                }
                r.add("acqN", 1);
                r.add("mcS", flips);
            }
        }
        // pre-aim: how far off the crosshair already was when an opponent came within 6 blocks
        for (int i = 1; i < w.n; i++) {
            if (Double.isNaN(err[i]) || !isNew(w.tick[i])) {
                continue;
            }
            boolean fresh = !w.hasOpp[i - 1] || Math.hypot((w.oppDx[i] - w.oppDx[i - 1]) / 1000.0,
                    (w.oppDz[i] - w.oppDz[i - 1]) / 1000.0) > 2.5;
            if (fresh) {
                r.add("preN", 1);
                r.add("preErrS", Math.abs(err[i]));
                if (Math.abs(err[i]) <= 10) {
                    r.add("preOn", 1);
                }
            }
        }
    }

    // ---------------------------------------------------------------- crosshair -> hit within reach

    static final double REACH = 3.0, HALF_WIDTH = 0.3, EYE = 1.62, EYE_SNEAK = 1.27;
    public static final int REACT_BINS = 16; // 50 ms bins, 0..15+ ticks

    // the crosshair is on the opponent's hitbox and they are in reach: within REACH blocks from the eye to the nearest
    // point of their hitbox (0.6 wide, 1.8 tall), the way the game measures reach
    private boolean onInReach(int i) {
        if (!w.hasOpp[i] || !w.hasRot[i]) {
            return false;
        }
        double dx = w.oppDx[i] / 1000.0, dz = w.oppDz[i] / 1000.0;
        double eye = (w.flags[i] & Window4.F_SNEAK) != 0 ? EYE_SNEAK : EYE;
        double feet = w.oppDy[i] / 1000.0 - eye; // their feet relative to the eye
        double nx = Math.max(0, Math.abs(dx) - HALF_WIDTH), nz = Math.max(0, Math.abs(dz) - HALF_WIDTH);
        double ny = feet > 0 ? feet : Math.max(0, -(feet + 1.8));
        if (nx * nx + ny * ny + nz * nz > REACH * REACH) {
            return false;
        }
        double dy = feet + 0.9, dist = Math.sqrt(dx * dx + dy * dy + dz * dz); // to their body centre
        double e = Schema4Features.wrap((double) w.yawExact[i] - Math.toDegrees(Math.atan2(-dx, dz)));
        return Math.abs(e) <= Math.toDegrees(Math.atan2(HALF_WIDTH, Math.max(dist, 0.1)));
    }

    // Reaction speed: for each hit that follows the opponent becoming hittable (crosshair on them, in reach), how long
    // that took. The clock starts at whichever came last, the crosshair landing on them or them coming within reach,
    // so tracking someone from further away and hitting as they step in does not count as a slow reaction
    // (trig_entry_to_click_ticks, the model input, counts from the crosshair landing at any distance). Hits in the
    // same on-target stretch as an earlier hit are tracking, not reacting, and are left out, as are stretches that
    // began before the window (their start is unknown). "r3S"/"r3Q" ms sums, "r3N" hits, "r3h<ticks>" 50 ms bins.
    private void reaction() {
        int lastHit = Integer.MIN_VALUE;
        for (int e = 0; e < w.m; e++) {
            if (w.eType[e] != Window4.ATTACK || (w.eG[e] & 0xFF) != 1) {
                continue;
            }
            int prev = lastHit;
            lastHit = w.eTick[e];
            if (!isNew(w.eTick[e])) {
                continue;
            }
            int k = frameAt(w.eTick[e]);
            if (k < 0 || !onInReach(k)) {
                continue;
            }
            int j = k;
            while (j > 0 && w.tick[j] - w.tick[j - 1] <= 2 && onInReach(j - 1)) {
                j--;
            }
            if (j == 0 || prev >= w.tick[j]) {
                continue; // began before the window, or already hit in this stretch
            }
            int ticks = w.tick[k] - w.tick[j];
            double ms = ticks * 50.0;
            r.add("r3N", 1);
            r.add("r3S", ms);
            r.add("r3Q", ms * ms);
            r.add("r3h" + Math.min(REACT_BINS - 1, ticks), 1);
        }
    }

    // ---------------------------------------------------------------- movement

    private void movement() {
        for (int i = 0; i < w.n; i++) {
            if (!w.hasOpp[i] || !isNew(w.tick[i])) {
                continue;
            }
            double h = horiz(i);
            if (h > 6) {
                continue;
            }
            r.add("fightT", 0.05);
            r.add("distS", h);
            r.add("distN", 1);
            if (i > 0 && w.hasOpp[i - 1] && w.tick[i] - w.tick[i - 1] <= 2) {
                // the player's angle around the opponent; atan2(z, x) grows clockwise seen from above
                double a0 = Math.atan2(-w.oppDz[i - 1], -w.oppDx[i - 1]), a1 = Math.atan2(-w.oppDz[i], -w.oppDx[i]);
                double da = Math.IEEEremainder(a1 - a0, 2 * Math.PI);
                if (Math.abs(da) > 0.005 && Math.abs(da) < 0.5) {
                    r.add(da > 0 ? "cw" : "ccw", 1);
                }
            }
        }
    }

    // ---------------------------------------------------------------- events: hits, strafing, knockback, hotbar

    private void events() {
        long lastHit = NONE;
        int lastTarget = 0;
        int bits = -1;
        int strafe = 0, lastSide = 0;
        long strafeStart = NONE, fwdRelease = NONE;
        long lastSwap = NONE;
        int lastDir = 0;
        List<long[]> kbs = new ArrayList<>(); // {nanos, counted}
        for (int e = 0; e < w.m; e++) {
            int t = w.eType[e];
            long ns = w.eNanos[e];
            boolean nw = isNew(w.eTick[e]);
            if (t == Window4.ATTACK && (w.eG[e] & 0xFF) == 1) {
                int target = w.eB[e];
                if (lastHit != NONE && target != lastTarget && ns - lastHit < 3_000_000_000L && nw) {
                    r.add("swS", (ns - lastHit) / 1e6);
                    r.add("swN", 1);
                }
                lastHit = ns;
                lastTarget = target;
                int f = frameAt(w.eTick[e]);
                if (nw && f >= 0 && w.hasOpp[f] && horiz(f) <= 6) {
                    r.add("hdS", horiz(f));
                    r.add("hdN", 1);
                }
            } else if (t == Window4.KNOCKBACK && Math.abs(w.eA[e]) + Math.abs((long) w.eC[e]) > 400) {
                if (nw) {
                    r.add("kbN", 1);
                }
                kbs.add(new long[]{ns, nw ? 1 : 0});
            } else if (t == Window4.INPUT) {
                int b = (int) w.eA[e];
                int f = frameAt(w.eTick[e]);
                boolean fighting = f >= 0 && w.hasOpp[f];
                if (bits >= 0) {
                    // jump pressed: the first press after a knockback within 600 ms
                    if ((b & 16) != 0 && (bits & 16) == 0) {
                        for (long[] kb : kbs) {
                            if (kb[1] == 1 && ns >= kb[0] && ns - kb[0] <= 600_000_000L) {
                                r.add("jrS", (ns - kb[0]) / 1e6);
                                r.add("jrN", 1);
                                kb[1] = 0;
                                break;
                            }
                        }
                    }
                    // w-tap length: forward released, then pressed again
                    if ((bits & 1) != 0 && (b & 1) == 0) {
                        fwdRelease = ns;
                    } else if ((bits & 1) == 0 && (b & 1) != 0 && fwdRelease != NONE) {
                        double ms = (ns - fwdRelease) / 1e6;
                        if (ms <= 600 && fighting && nw) {
                            r.add("wtS", ms);
                            r.add("wtN", 1);
                        }
                        fwdRelease = NONE;
                    }
                }
                // strafing: left only -1, right only +1
                int side = (b & 2) != 0 && (b & 8) == 0 ? -1 : (b & 8) != 0 && (b & 2) == 0 ? 1 : 0;
                if (side != strafe) {
                    if (strafe != 0 && strafeStart != NONE && fighting && nw) {
                        double ms = (ns - strafeStart) / 1e6;
                        if (ms <= 3000) {
                            r.add("holdS", ms);
                            r.add("holdN", 1);
                        }
                    }
                    if (side != 0) {
                        if (lastSide != 0 && side != lastSide && fighting && nw) {
                            r.add("strS", 1);
                        }
                        lastSide = side;
                        strafeStart = ns;
                    } else {
                        strafeStart = NONE;
                    }
                    strafe = side;
                }
                bits = b;
            } else if (t == Window4.HOTBAR_SWAP) {
                if (w.eA[e] == 40) {
                    if (nw) {
                        r.add("offN", 1); // swap to the off hand (F)
                    }
                    continue;
                }
                int fromS = (int) w.eA[e], to = w.eB[e];
                if (fromS == to || to < 0 || to > 8 || fromS < 0 || fromS > 8) {
                    continue;
                }
                int diff = Math.floorMod(to - fromS, 9);
                int dir = diff <= 4 ? 1 : -1;
                int dist = Math.min(diff, 9 - diff);
                if (nw) {
                    r.add("swapN", 1);
                    r.hb[to]++;
                    if (dist >= 2) {
                        r.add("keyN", 1);   // a jump of 2+ slots: a number key
                    } else if (lastSwap != NONE && ns - lastSwap < 100_000_000L && dir == lastDir) {
                        r.add("scrollN", 1); // one slot at a time in quick steps: the scroll wheel
                    }
                }
                lastSwap = dist == 1 ? ns : NONE;
                lastDir = dir;
            }
        }
    }

    // ---------------------------------------------------------------- clicks

    private void clicks() {
        long prev = NONE;
        for (int e = 0; e < w.m; e++) {
            if (w.eType[e] != Window4.SWING) {
                continue;
            }
            long ns = w.eNanos[e];
            if (isNew(w.eTick[e])) {
                r.add("lN", 1);
                gap(r.gl, prev, ns);
            }
            prev = ns;
        }
        prev = NONE;
        int lastCt = Integer.MIN_VALUE;
        for (int s = 0; s < w.sm; s++) {
            if (w.sClientTick[s] == lastCt) {
                continue; // a place and a use from one click
            }
            lastCt = w.sClientTick[s];
            long ns = w.sNanos[s];
            if (isNew(w.sTick[s])) {
                r.add("rN", 1);
                gap(r.gr, prev, ns);
            }
            prev = ns;
        }
    }

    private static void gap(int[] h, long prev, long ns) {
        if (prev == NONE) {
            return;
        }
        double ms = (ns - prev) / 1e6;
        if (ms >= 0 && ms < GAP_BINS * 25) {
            h[(int) (ms / 25)]++;
        }
    }

    // ---------------------------------------------------------------- hotbar layout kinds

    public static final List<String> KINDS = List.of("", "sword", "axe", "mace", "spear", "bow", "crossbow", "trident",
            "pearl", "gapple", "god apple", "totem", "potion", "cobweb", "blocks", "food", "shield", "water", "lava",
            "crystal", "obsidian", "anchor", "glowstone", "wind charge", "rod", "tnt", "pickaxe", "other");

    /** The kind of an item for the hotbar layout, from its material name. */
    public static int kind(String name, boolean block, boolean edible) {
        if (name == null || name.isEmpty() || name.endsWith("AIR")) {
            return 0;
        }
        String k;
        if (name.endsWith("_SWORD")) k = "sword";
        else if (name.endsWith("_AXE")) k = "axe";
        else if (name.equals("MACE")) k = "mace";
        else if (name.endsWith("_SPEAR")) k = "spear";
        else if (name.equals("BOW")) k = "bow";
        else if (name.equals("CROSSBOW")) k = "crossbow";
        else if (name.equals("TRIDENT")) k = "trident";
        else if (name.equals("ENDER_PEARL")) k = "pearl";
        else if (name.equals("GOLDEN_APPLE")) k = "gapple";
        else if (name.equals("ENCHANTED_GOLDEN_APPLE")) k = "god apple";
        else if (name.equals("TOTEM_OF_UNDYING")) k = "totem";
        else if (name.endsWith("POTION")) k = "potion";
        else if (name.equals("COBWEB")) k = "cobweb";
        else if (name.equals("SHIELD")) k = "shield";
        else if (name.equals("WATER_BUCKET")) k = "water";
        else if (name.equals("LAVA_BUCKET")) k = "lava";
        else if (name.equals("END_CRYSTAL")) k = "crystal";
        else if (name.equals("OBSIDIAN")) k = "obsidian";
        else if (name.equals("RESPAWN_ANCHOR")) k = "anchor";
        else if (name.equals("GLOWSTONE")) k = "glowstone";
        else if (name.equals("WIND_CHARGE")) k = "wind charge";
        else if (name.equals("FISHING_ROD")) k = "rod";
        else if (name.equals("TNT") || name.equals("TNT_MINECART")) k = "tnt";
        else if (name.endsWith("_PICKAXE")) k = "pickaxe";
        else if (block) k = "blocks";
        else if (edible) k = "food";
        else k = "other";
        return KINDS.indexOf(k);
    }

    // for tests
    static String describe(Result r) {
        return r.x + " ts=" + Arrays.toString(r.ts) + " sens=" + r.sens;
    }
}
