package dev.grimml.detect.scan;

public final class Fight {

    // a verdict for a fight
    public record Verdict(int windows, int flagged, double meanScore, boolean alert) {
        // returns the share of flagged windows
        public double share() {
            return windows == 0 ? 0.0 : (double) flagged / windows;
        }
    }

    private long lastSeenNanos;
    private int windows;
    private int flagged;
    private double scoreSum;
    private boolean alerted;

    /**
     * How sure a stretch must be before it alerts.
     *
     * @param overlap windows that share each tick (8 s windows scored every 2 s = 4). Neighbouring windows are not
     *                independent, so a stretch of n windows counts as n / overlap samples. 1 = treat them as independent.
     * @param judgeZ  z of the Wilson lower bound when a block or fight ends; 0 = the plain share of flagged windows
     */
    public record Rule(double overlap, double judgeZ) {
        public static final Rule PLAIN = new Rule(1.0, 0.0);

        public Rule {
            overlap = Math.max(1.0, overlap);
            judgeZ = Math.max(0.0, judgeZ);
        }

        // true when flagged out of n is surely at or over the line at z
        boolean over(int flagged, int n, double z, double line) {
            return wilsonLow(flagged / overlap, n / overlap, z) >= line;
        }
    }

    // adds one scored window and returns the verdict when this window closes or alerts it early
    public Verdict add(long now, double score, double windowThreshold, double alertShare,
                       int blockWindows, int minWindows, long gapNs, double earlyZ, int earlyMinWindows, Rule rule) {
        Verdict ended = expire(now, alertShare, minWindows, gapNs, rule);
        lastSeenNanos = now;
        windows++;
        scoreSum += score;
        if (score >= windowThreshold) {
            flagged++;
        }
        if (windows >= blockWindows) {
            return judge(alertShare, minWindows, rule);
        }
        if (ended == null && earlyZ > 0 && !alerted && windows >= earlyMinWindows
                && rule.over(flagged, windows, earlyZ, alertShare)) {
            alerted = true;
            return new Verdict(windows, flagged, scoreSum / windows, true);
        }
        return ended;
    }

    // judges and clears the stretch if the fight has ended (nothing scored for longer than gapNs), else null.
    public Verdict expire(long now, double alertShare, int minWindows, long gapNs, Rule rule) {
        if (windows == 0 || now - lastSeenNanos <= gapNs) {
            return null;
        }
        return judge(alertShare, minWindows, rule);
    }

    // returns the number of windows
    public int windows() {
        return windows;
    }

    // returns the number of flagged windows in the stretch so far
    public int flagged() {
        return flagged;
    }

    // returns the average score of the stretch so far (0 before the first window)
    public double meanScore() {
        return windows == 0 ? 0.0 : scoreSum / windows;
    }

    /**
     * How clearly a flagged stretch cleared its alert line: 0 = its flagged share is on the line, 1 = every window
     * flagged, linear in between. The verdict already made sure the stretch is long enough to trust (Wilson bound);
     * this only says how far over the line it was. Punishment groups weight a flagged fight by it.
     * (Replayed on 2026-12 telemetry: recorded cheat fights median 1.0, real-server alerts on Kill Aura, Aim Assist and
     * Triggerbot median 0.5-0.6.)
     */
    public static double strength(int flagged, int windows, double line) {
        if (windows <= 0 || line >= 1.0) {
            return 1.0;
        }
        return Math.max(0.0, Math.min(1.0, ((double) flagged / windows - line) / (1.0 - line)));
    }

    // returns the lower end of the Wilson score interval for flagged out of n at z standard deviations
    // (doubles: n may be an effective sample size). z = 0 gives the plain share.
    static double wilsonLow(double flagged, double n, double z) {
        double p = (double) flagged / n;
        double z2 = z * z;
        double centre = p + z2 / (2.0 * n);
        double spread = z * Math.sqrt(p * (1 - p) / n + z2 / (4.0 * n * n));
        return (centre - spread) / (1 + z2 / n);
    }

    private Verdict judge(double alertShare, int minWindows, Rule rule) {
        Verdict v = windows < minWindows || alerted ? null
                : new Verdict(windows, flagged, scoreSum / windows, rule.over(flagged, windows, rule.judgeZ(), alertShare));
        alerted = false;
        windows = 0;
        flagged = 0;
        scoreSum = 0;
        return v;
    }
}
