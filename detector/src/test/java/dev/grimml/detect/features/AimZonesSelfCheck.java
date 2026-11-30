package dev.grimml.detect.features;

/**
 * Aim zones: the crosshair's height and sideways offset on the opponent land in the right grid cells, and each hit is
 * sent as its exact position in centimetres (left of the opponent negative, as the attacker sees it).
 */
public final class AimZonesSelfCheck {

    public static void main(String[] args) {
        // opponent 3 blocks straight ahead (yaw 0 looks along +z), same height
        Window4 w = new Window4(8, 4);
        double[][] aims = { // {height m, sideways m}
                {1.55, 0},     // head, centre
                {0.05, 0},     // feet
                {1.0, 0.2},    // chest, right
                {1.0, -0.2},   // chest, left
                {1.0, 2.0},    // far right: off the grid
        };
        for (int i = 0; i < aims.length; i++) {
            w.tick[i] = i;
            w.hasRot[i] = true;
            w.hasOpp[i] = true;
            w.oppDz[i] = 3000;
            w.pitchExact[i] = (float) -Math.toDegrees(Math.atan2(aims[i][0] - 1.62, 3));
            w.yawExact[i] = (float) Math.toDegrees(Math.atan2(aims[i][1], 3));
        }
        w.n = aims.length;
        // hits on the right-chest and left-chest ticks
        for (int e = 0; e < 2; e++) {
            w.eType[e] = Window4.ATTACK;
            w.eG[e] = 1;
            w.eTick[e] = 2 + e;
        }
        w.m = 2;

        int[] z = Schema4Features.aimZones(w);
        int cols = Schema4Features.ZONE_COLS;
        int zones = Schema4Features.ZONES;
        check(z[17 * cols + 4] + z[17 * cols + 5] == 1, "head aim in row 17 (1.53-1.62 m), centre");
        check(z[4] + z[5] == 1, "feet aim in row 0");
        check(z[11 * cols + 7] == 1, "right chest: row 11, col 7 (0.18-0.27 m right)");
        check(z[11 * cols + 2] == 1, "left chest: row 11, col 2");
        check(z[zones - 1] == 1, "far aim off the grid");
        check(z.length == zones + 4, "two hits, x and y each: " + (z.length - zones));
        check(z[zones] == 20 && z[zones + 1] == 100 && z[zones + 2] == -20 && z[zones + 3] == 100,
                "hit positions in cm: " + z[zones] + "," + z[zones + 1] + " " + z[zones + 2] + "," + z[zones + 3]);
        System.out.println("aim zones self-check ok");
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
