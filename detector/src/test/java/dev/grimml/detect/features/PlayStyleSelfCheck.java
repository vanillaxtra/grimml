package dev.grimml.detect.features;

import dev.grimml.detect.style.PvpLog;

import java.util.Map;
import java.util.Random;
import java.util.UUID;

/**
 * Play-style numbers on made-up windows with known answers: sensitivity from the turn step, a flick past the target,
 * target switch time, number keys vs scrolling, held right clicks, only-new counting, and the fight results.
 */
public final class PlayStyleSelfCheck {

    public static void main(String[] args) {
        sensitivity();
        flick();
        events();
        reaction();
        pvp();
        System.out.println("play style self-check ok");
    }

    // opponent 3 blocks straight ahead (yaw 0 looks at them)
    private static Window4 window(int n) {
        Window4 w = new Window4(Math.max(n, 8), 64);
        for (int i = 0; i < n; i++) {
            w.tick[i] = 100 + i;
            w.hasRot[i] = true;
            w.hasOpp[i] = true;
            w.oppDz[i] = 3000;
        }
        w.n = n;
        return w;
    }

    private static void sensitivity() {
        for (double pct : new double[]{12.5, 87.5, 143}) {
            double step = PlayStyle.stepFromSens(pct);
            Window4 w = window(80);
            Random rnd = new Random(7);
            double pitch = 0;
            for (int i = 0; i < 80; i++) {
                int counts = rnd.nextInt(11) - 5;
                pitch += counts * step;
                pitch = Math.max(-60, Math.min(60, pitch));
                w.pitchExact[i] = (float) pitch;
            }
            PlayStyle.Result r = PlayStyle.compute(w, Integer.MIN_VALUE);
            check(Math.abs(r.sens - pct) < 0.5 && r.sensFit > 0.9, "sensitivity " + pct + "% read as " + r.sens + " fit " + r.sensFit);
        }
        // no common step: smooth (interpolated) turns give no estimate
        Window4 w = window(80);
        for (int i = 0; i < 80; i++) {
            w.pitchExact[i] = (float) (Math.sin(i * 0.37) * 20 + i * 0.0137);
        }
        check(Double.isNaN(PlayStyle.compute(w, Integer.MIN_VALUE).sens), "no estimate without a step");
    }

    private static void flick() {
        // 30 degrees left of them, a fast turn right that stops 3 degrees past
        float[] yaw = {-30, -30, -20, -10, 3, 3, 3.2f, 3.1f};
        Window4 w = window(yaw.length);
        for (int i = 0; i < yaw.length; i++) {
            w.yawExact[i] = yaw[i];
        }
        PlayStyle.Result r = PlayStyle.compute(w, Integer.MIN_VALUE);
        check(r.x.getOrDefault("flkN", 0.0) == 1 && r.x.getOrDefault("flkOver", 0.0) == 1
                && Math.abs(r.x.get("flkEnd") - 3) < 1e-6, "one flick, 3 degrees past: " + r.x);
        check(r.x.get("acqN") == 1 && r.x.get("mcS") == 1, "landed on them (3 degrees), then one correction back: " + r.x);
        // the same window with everything already counted
        PlayStyle.Result again = PlayStyle.compute(w, w.tick[w.n - 1]);
        check(again.x.isEmpty(), "nothing new: " + again.x);
    }

    private static void events() {
        Window4 w = window(20);
        long ms = 1_000_000L;
        // hits: target 5, then target 6 300 ms later
        attack(w, 102, 0, 5);
        attack(w, 108, 300 * ms, 6);
        // hotbar: 0 -> 3 (a number key), 3 -> 4 -> 5 50 ms apart (scrolling)
        swap(w, 103, 100 * ms, 0, 3);
        swap(w, 104, 150 * ms, 3, 4);
        swap(w, 105, 200 * ms, 4, 5);
        // right clicks held down: every 200 ms
        for (int k = 0; k < 4; k++) {
            int j = w.sm++;
            w.sKind[j] = Window4.S_PLACE;
            w.sTick[j] = 102 + 4 * k;
            w.sClientTick[j] = 50 + 4 * k;
            w.sNanos[j] = 200 * ms * k;
        }
        PlayStyle.Result r = PlayStyle.compute(w, Integer.MIN_VALUE);
        Map<String, Double> x = r.x;
        check(x.get("swN") == 1 && Math.abs(x.get("swS") - 300) < 1e-6, "target switch 300 ms: " + x);
        check(x.get("swapN") == 3 && x.get("keyN") == 1 && x.get("scrollN") == 1, "1 number key, 1 scroll: " + x);
        check(r.hb[3] == 1 && r.hb[4] == 1 && r.hb[5] == 1, "slots picked");
        check(r.gr[8] == 3 && x.get("rN") == 4, "3 gaps of 200 ms between 4 right clicks: " + java.util.Arrays.toString(r.gr));
        check(x.get("hdN") == 2 && Math.abs(x.get("hdS") - 6) < 1e-6, "two hits at 3 blocks");
        // only what came after tick 105
        PlayStyle.Result late = PlayStyle.compute(w, 105);
        check(late.x.get("swN") == 1 && late.x.get("swapN") == null && late.x.get("rN") == 3,
                "only new: the switch (tick 108) and 3 clicks: " + late.x);
    }

    // crosshair -> hit counts only the time the opponent was within 3 blocks: aimed at them the whole time from 5
    // blocks out, they step in at tick 110 and get hit at 115 = 250 ms (from the crosshair landing it would be 750)
    private static void reaction() {
        Window4 w = window(20);
        for (int i = 0; i < 20; i++) {
            w.oppDz[i] = i < 10 ? 5000 : 2500;
        }
        attack(w, 115, 0, 5);
        attack(w, 117, 0, 5); // still on them since 110: tracking, not a new reaction
        PlayStyle.Result r = PlayStyle.compute(w, Integer.MIN_VALUE);
        check(r.x.get("r3N") == 1 && r.x.get("r3S") == 250 && r.x.get("r3h5") == 1,
                "in reach from tick 110, the second hit left out: " + r.x);
        // look away and back: the next hit is a new reaction
        Window4 again = window(20);
        for (int i = 0; i < 20; i++) {
            again.oppDz[i] = 2500;
            again.yawExact[i] = (i >= 3 && i < 8) || i >= 12 ? 0 : 40; // on 103-107, off, on again from 112
        }
        attack(again, 105, 0, 5);
        attack(again, 113, 0, 5);
        PlayStyle.Result ra = PlayStyle.compute(again, Integer.MIN_VALUE);
        check(ra.x.get("r3N") == 2 && ra.x.get("r3S") == 100 + 50, "two reactions, 100 and 50 ms: " + ra.x);
        // a hit with the crosshair off them is not counted; out of reach is not counted
        Window4 off = window(20);
        for (int i = 0; i < 20; i++) {
            off.oppDz[i] = 2500;
            off.yawExact[i] = i >= 12 ? 0 : 40; // lands on them at tick 112
        }
        attack(off, 111, 0, 5);  // still 40 degrees off
        attack(off, 116, 0, 5);  // 4 ticks after landing
        Window4 far = window(20); // 3.5 blocks ahead: 3.2 from the eye to their hitbox, out of reach
        for (int i = 0; i < 20; i++) {
            far.oppDz[i] = 3500;
        }
        attack(far, 110, 0, 5);
        Window4 edge = window(20); // 3.25 blocks ahead: 2.95 to their hitbox, a hit at the edge of reach counts
        for (int i = 0; i < 20; i++) {
            edge.oppDz[i] = 3250;
            edge.yawExact[i] = i >= 5 ? 0 : 40;
        }
        attack(edge, 110, 0, 5);
        check(PlayStyle.compute(edge, Integer.MIN_VALUE).x.get("r3N") == 1, "edge of reach counted");
        PlayStyle.Result o = PlayStyle.compute(off, Integer.MIN_VALUE);
        check(o.x.get("r3N") == 1 && o.x.get("r3S") == 200, "only the hit on them: " + o.x);
        check(!PlayStyle.compute(far, Integer.MIN_VALUE).x.containsKey("r3N"), "out of reach not counted");
        // only new hits count, like every other play-style number
        check(!PlayStyle.compute(w, 117).x.containsKey("r3N"), "already counted");
    }

    private static void attack(Window4 w, int tick, long nanos, int target) {
        int e = w.m++;
        w.eType[e] = Window4.ATTACK;
        w.eTick[e] = tick;
        w.eNanos[e] = nanos;
        w.eB[e] = target;
        w.eG[e] = 1;
    }

    private static void swap(Window4 w, int tick, long nanos, int from, int to) {
        int e = w.m++;
        w.eType[e] = Window4.HOTBAR_SWAP;
        w.eTick[e] = tick;
        w.eNanos[e] = nanos;
        w.eA[e] = from;
        w.eB[e] = to;
    }

    private static void pvp() {
        PvpLog log = new PvpLog();
        UUID a = new UUID(1, 1), b = new UUID(2, 2);
        long t = 1_000_000_000L, ms = 1_000_000L;
        for (int i = 0; i < 3; i++) log.hit(a, b, 4, t += 500 * ms);
        log.hit(b, a, 3, t += 500 * ms);
        for (int i = 0; i < 2; i++) log.hit(a, b, 4, t += 500 * ms);
        log.death(b, t += 100 * ms);
        log.pop(a, t);
        log.offHand(a, false, t + 100 * ms);
        log.offHand(a, true, t + 400 * ms);
        Map<String, Double> x = log.drain(a);
        check(x.get("kills") == 1 && x.get("hitsToKill") == 5, "a killed b in 5 hits: " + x);
        check(x.get("firstN") == 1 && x.get("firstWon") == 1, "a hit first and won");
        check(x.get("comboS") == 5 && x.get("comboN") == 2 && x.get("comboMax") == 3, "combos 3 and 2: " + x);
        check(x.get("dmgOut") == 20 && x.get("dmgIn") == 3, "damage 20 out, 3 in");
        check(Math.abs(x.get("retotS") - 400) < 1e-6 && x.get("retotN") == 1, "re-totem in 400 ms");
        Map<String, Double> y = log.drain(b);
        check(y.get("deaths") == 1 && y.get("comboMax") == 1 && y.get("firstN") == null, "b: died, one 1-hit combo: " + y);
        check(log.drain(a) == null, "drained once");
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
