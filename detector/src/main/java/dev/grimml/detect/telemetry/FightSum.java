package dev.grimml.detect.telemetry;

import dev.grimml.detect.features.PlayStyle;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * One fight's windows added together, for the fights the sampler does not send in full: the receiver builds player
 * profiles from every fight, while training only gets the sampled ones (it ignores "fsum" lines).
 *
 * Per feature the sum, the sum of squares and how many windows had it (so the receiver gets the mean and the spread
 * between windows), crosshair-to-hit and CPS histograms, the aim grid and hit positions, and the play-style sums.
 */
final class FightSum {

    static final int REACT_BINS = 16;   // 0..15+ ticks, as the receiver's
    static final int CPS_BINS = 21;     // 0..20+
    static final int MAX_HIT_NUMBERS = 400; // 200 hits a fight
    static final int MAX_SENS = 60;
    static final int MAX_LAYOUTS = 3;

    private final int reactCol;
    private final int cpsCol;
    int windows;
    double[] fs;
    double[] fq;
    int[] fn;
    final int[] react = new int[REACT_BINS];
    final int[] cps = new int[CPS_BINS];
    int[] z;
    final List<Integer> hp = new ArrayList<>();
    final Map<String, Double> x = new LinkedHashMap<>();
    final int[] ts = new int[10];
    final int[] gl = new int[20];
    final int[] gr = new int[20];
    final int[] hb = new int[9];
    final Map<String, Integer> layouts = new LinkedHashMap<>();
    final List<Double> sens = new ArrayList<>();

    FightSum(int reactCol, int cpsCol) {
        this.reactCol = reactCol;
        this.cpsCol = cpsCol;
    }

    /** One window: its features, zones (grid then hit x,y pairs, as Schema4Features.aimZones) and play style. */
    void add(double[] f, int[] zones, int grid, PlayStyle.Result st) {
        windows++;
        if (fs == null) {
            fs = new double[f.length];
            fq = new double[f.length];
            fn = new int[f.length];
        }
        for (int i = 0; i < Math.min(f.length, fs.length); i++) {
            if (Double.isFinite(f[i])) {
                fs[i] += f[i];
                fq[i] += f[i] * f[i];
                fn[i]++;
            }
        }
        if (reactCol >= 0 && reactCol < f.length && Double.isFinite(f[reactCol])) {
            react[(int) Math.max(0, Math.min(REACT_BINS - 1, Math.round(f[reactCol])))]++;
        }
        if (cpsCol >= 0 && cpsCol < f.length && Double.isFinite(f[cpsCol])) {
            cps[(int) Math.max(0, Math.min(CPS_BINS - 1, Math.round(f[cpsCol])))]++;
        }
        if (zones != null) {
            int g = Math.min(grid, zones.length);
            if (z == null) {
                z = new int[g];
            }
            for (int i = 0; i < Math.min(g, z.length); i++) {
                z[i] += zones[i];
            }
            for (int i = g; i + 1 < zones.length && hp.size() + 2 <= MAX_HIT_NUMBERS; i += 2) {
                hp.add(zones[i]);
                hp.add(zones[i + 1]);
            }
        }
        if (st != null) {
            for (var e : st.x.entrySet()) {
                x.merge(e.getKey(), e.getValue(), "comboMax".equals(e.getKey()) ? Math::max : Double::sum);
            }
            sum(ts, st.ts);
            sum(gl, st.gl);
            sum(gr, st.gr);
            sum(hb, st.hb);
            boolean anySlot = false;
            for (int v : st.layout) {
                anySlot |= v != 0;
            }
            if (anySlot) {
                String key = java.util.Arrays.toString(st.layout).replace(" ", "");
                if (layouts.containsKey(key) || layouts.size() < 16) {
                    layouts.merge(key, 1, Integer::sum);
                }
            }
            if (Double.isFinite(st.sens) && st.sensFit >= 0.8 && sens.size() < MAX_SENS) {
                sens.add(Math.round(st.sens * 10) / 10.0);
            }
        }
    }

    private static void sum(int[] into, int[] v) {
        for (int i = 0; i < Math.min(into.length, v.length); i++) {
            into[i] += v[i];
        }
    }

    /** The "fsum" line: fightFields is the fight line's fields without its braces. */
    String line(String fightFields) {
        StringBuilder sb = new StringBuilder(4096).append("{\"type\":\"fsum\",").append(fightFields)
                .append(",\"n\":").append(windows);
        if (fs != null) {
            doubles(sb, "fs", fs);
            doubles(sb, "fq", fq);
            ints(sb, "fn", fn, true);
        }
        ints(sb, "rh", react, false);
        ints(sb, "ch", cps, false);
        if (z != null) {
            ints(sb, "z", z, false);
        }
        if (!hp.isEmpty()) {
            sb.append(",\"hp\":[");
            for (int i = 0; i < hp.size(); i++) {
                sb.append(i > 0 ? "," : "").append(hp.get(i));
            }
            sb.append(']');
        }
        if (!x.isEmpty()) {
            sb.append(",\"x\":{");
            boolean first = true;
            for (var e : x.entrySet()) {
                sb.append(first ? "" : ",").append('"').append(e.getKey()).append("\":");
                Telemetry.number(sb, e.getValue());
                first = false;
            }
            sb.append('}');
        }
        ints(sb, "ts", ts, false);
        ints(sb, "gl", gl, false);
        ints(sb, "gr", gr, false);
        ints(sb, "hb", hb, false);
        if (!layouts.isEmpty()) {
            sb.append(",\"hls\":[");
            int k = 0;
            for (var e : layouts.entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).limit(MAX_LAYOUTS).toList()) {
                String inner = e.getKey().substring(1, e.getKey().length() - 1);
                sb.append(k++ > 0 ? "," : "").append('[').append(inner).append(',').append(e.getValue()).append(']');
            }
            sb.append(']');
        }
        if (!sens.isEmpty()) {
            sb.append(",\"sv\":[");
            for (int i = 0; i < sens.size(); i++) {
                sb.append(i > 0 ? "," : "");
                Telemetry.number(sb, sens.get(i));
            }
            sb.append(']');
        }
        return sb.append('}').toString();
    }

    private static void doubles(StringBuilder sb, String name, double[] v) {
        sb.append(",\"").append(name).append("\":[");
        for (int i = 0; i < v.length; i++) {
            sb.append(i > 0 ? "," : "");
            Telemetry.number(sb, v[i]);
        }
        sb.append(']');
    }

    // left out when all zero, unless always
    private static void ints(StringBuilder sb, String name, int[] v, boolean always) {
        boolean any = always;
        for (int i = 0; i < v.length && !any; i++) {
            any = v[i] != 0;
        }
        if (!any) {
            return;
        }
        sb.append(",\"").append(name).append("\":[");
        for (int i = 0; i < v.length; i++) {
            sb.append(i > 0 ? "," : "").append(v[i]);
        }
        sb.append(']');
    }
}
