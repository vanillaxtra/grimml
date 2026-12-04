package dev.grimml.detect.grim;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * This is the punishments class for the GrimMLDetector.
 * It is used to count the violations of the ML checks and return the console commands for every violation count it just reached.
 * 
 * Punishment groups where each group counts the violations of its checks together (minus decay) and returns the
 * console commands for every violation count it just reached. This is used to punish the players.
 * 
 */
public final class Punishments {

    /**
     * @param weakestFight what one flagged ML fight adds when it only just crossed its alert line; a fight flagged in
     *                     every window adds 1, and in between it scales with the flagged share. 1 = every fight adds 1.
     *                     Rule checks always add 1.
     */
    public record Group(String name, Set<String> checks, double decayPerMinute, NavigableMap<Integer, List<String>> at,
                       double weakestFight) {

        public Group {
            weakestFight = Math.max(0.05, Math.min(1.0, weakestFight));
        }

        public Group(String name, Set<String> checks, double decayPerMinute, NavigableMap<Integer, List<String>> at) {
            this(name, checks, decayPerMinute, at, 1.0);
        }

        // what one flag adds: strength is Fight.strength (0..1) for ML fights, below 0 for rule checks
        public double weight(double strength) {
            return strength < 0 ? 1.0 : weakestFight + (1.0 - weakestFight) * Math.min(1.0, strength);
        }

        // checks must be lower case.
        public boolean covers(String checkName) {
            return checks.contains("*") || checks.contains(checkName.toLowerCase(Locale.ROOT))
                    || checks.contains(GrimBridge.friendly(checkName).toLowerCase(Locale.ROOT));
        }
    }

    public record Fired(Group group, int violations, List<String> commands) {
    }

    // per player
    private final Map<UUID, Map<String, double[]>> counts = new ConcurrentHashMap<>();

    // adds one violation of checkName (a rule check) to every group that covers it and returns the thresholds reached.
    public List<Fired> flag(UUID player, String checkName, List<Group> groups, long nowMs) {
        return flag(player, checkName, groups, nowMs, -1.0);
    }

    /**
     * Adds one flag of checkName to every group that covers it, weighted by strength (see {@link Group#weight}), and
     * returns the thresholds reached.
     */
    public List<Fired> flag(UUID player, String checkName, List<Group> groups, long nowMs, double strength) {
        List<Fired> out = new ArrayList<>();
        counts.compute(player, (key, existing) -> {
            Map<String, double[]> mine = existing == null ? new ConcurrentHashMap<>() : existing;
            for (Group g : groups) {
                if (!g.covers(checkName)) {
                    continue;
                }
                double[] c = mine.computeIfAbsent(g.name(), k -> new double[2]);
                double before = c[0];
                if (c[1] != 0 && g.decayPerMinute() > 0) { // decays the violations by the decay per minute
                    before = Math.max(0.0, before - (nowMs - c[1]) / 60_000.0 * g.decayPerMinute());
                }
                double after = before + g.weight(strength);
                c[0] = after;
                c[1] = nowMs;
                // compares rounded counts, like %vl% in alerts: with decay the raw count sits just under a whole
                // number (1.99 after two quick flags), so raw values would miss thresholds. Every threshold the
                // rounded count passed on the way up fires once (a flag adds at most 1, so at most one).
                int was = (int) Math.round(before);
                int reached = (int) Math.round(after);
                for (var e : g.at().subMap(was, false, reached, true).entrySet()) {
                    out.add(new Fired(g, e.getKey(), e.getValue()));
                }
            }
            return mine;
        });
        return out;
    }

    public double violations(UUID player, String group) {
        Map<String, double[]> mine = counts.get(player);
        double[] c = mine == null ? null : mine.get(group);
        return c == null ? 0.0 : c[0];
    }

    public void prune(List<Group> groups, long nowMs) {
        Map<String, Double> decayByGroup = new java.util.HashMap<>();
        for (Group g : groups) {
            decayByGroup.put(g.name(), g.decayPerMinute());
        }
        for (UUID player : counts.keySet()) {
            counts.computeIfPresent(player, (key, mine) -> {
                mine.entrySet().removeIf(entry -> {
                    Double decay = decayByGroup.get(entry.getKey());
                    if (decay == null) {
                        return true;
                    }
                    double[] c = entry.getValue();
                    return decay > 0 && c[0] - (nowMs - c[1]) / 60_000.0 * decay <= 0.0;
                });
                return mine.isEmpty() ? null : mine;
            });
        }
    }
}
