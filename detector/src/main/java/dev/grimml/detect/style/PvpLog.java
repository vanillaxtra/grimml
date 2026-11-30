package dev.grimml.detect.style;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Fight results for the profile pages (telemetry only): combos, hits per kill, first hit, damage, re-totem, pearls and
 * gapples. The main thread writes (Bukkit events), the scan thread drains each player's sums into their next window
 * line, so every result is sent once.
 *
 * An exchange is two players hitting each other with no 10 s gap. It has a first hitter and runs of hits by one side
 * (combos). A death in an exchange is a kill for the other side.
 */
public final class PvpLog {

    static final long EXCHANGE_NS = 10_000_000_000L, RETOTEM_GIVE_UP_NS = 10_000_000_000L;

    private static final class Sums {
        final Map<String, Double> x = new HashMap<>();
        long lastHurt, lastHit, popAt;

        void add(String k, double v) {
            x.merge(k, v, Double::sum);
        }
    }

    private static final class Exchange {
        final UUID a, b, first;
        long last;
        int hitsA, hitsB;
        UUID streakBy;
        int streak;

        Exchange(UUID a, UUID b, UUID first, long now) {
            this.a = a;
            this.b = b;
            this.first = first;
            this.last = now;
        }
    }

    private final Map<UUID, Sums> sums = new ConcurrentHashMap<>();
    private final Map<String, Exchange> exchanges = new HashMap<>(); // main thread only

    private Sums of(UUID id) {
        return sums.computeIfAbsent(id, k -> new Sums());
    }

    private static String key(UUID a, UUID b) {
        return a.compareTo(b) < 0 ? a + ":" + b : b + ":" + a;
    }

    // ---------------------------------------------------------------- main thread

    /** A player hit another player (melee or projectile) for damage after armour. */
    public void hit(UUID attacker, UUID victim, double damage, long now) {
        Sums at = of(attacker), vi = of(victim);
        synchronized (at) {
            at.add("dmgOut", damage);
            at.add("hitsOut", 1);
            at.lastHit = now;
        }
        synchronized (vi) {
            vi.add("dmgIn", damage);
            vi.lastHurt = now;
        }
        String k = key(attacker, victim);
        Exchange ex = exchanges.get(k);
        if (ex != null && now - ex.last > EXCHANGE_NS) {
            close(ex);
            ex = null;
        }
        if (ex == null) {
            ex = new Exchange(attacker, victim, attacker, now);
            exchanges.put(k, ex);
        }
        ex.last = now;
        if (attacker.equals(ex.a)) {
            ex.hitsA++;
        } else {
            ex.hitsB++;
        }
        if (attacker.equals(ex.streakBy)) {
            ex.streak++;
        } else {
            combo(ex);
            ex.streakBy = attacker;
            ex.streak = 1;
        }
    }

    /** A player died; the other side of their exchange (if it is still going) gets the kill. */
    public void death(UUID victim, long now) {
        for (Iterator<Exchange> it = exchanges.values().iterator(); it.hasNext(); ) {
            Exchange ex = it.next();
            if (!ex.a.equals(victim) && !ex.b.equals(victim)) {
                continue;
            }
            it.remove();
            if (now - ex.last > EXCHANGE_NS) {
                combo(ex);
                continue;
            }
            UUID winner = ex.a.equals(victim) ? ex.b : ex.a;
            int winnerHits = winner.equals(ex.a) ? ex.hitsA : ex.hitsB;
            combo(ex);
            Sums w = of(winner), l = of(victim);
            synchronized (w) {
                w.add("kills", 1);
                w.add("hitsToKill", winnerHits);
            }
            synchronized (l) {
                l.add("deaths", 1);
            }
            Sums f = of(ex.first);
            synchronized (f) {
                f.add("firstN", 1);
                if (ex.first.equals(winner)) {
                    f.add("firstWon", 1);
                }
            }
        }
    }

    /** A totem popped in the off hand. The re-totem time is when one is back there (offHandTotem). */
    public void pop(UUID id, long now) {
        Sums s = of(id);
        synchronized (s) {
            s.add("pops", 1);
            s.popAt = now;
        }
    }

    /** Main thread, every 2 ticks for players with a pending pop: is a totem back in the off hand? */
    public boolean waitingForTotem(UUID id) {
        Sums s = sums.get(id);
        return s != null && s.popAt != 0;
    }

    public void offHand(UUID id, boolean totem, long now) {
        Sums s = sums.get(id);
        if (s == null) {
            return;
        }
        synchronized (s) {
            if (s.popAt == 0) {
                return;
            }
            if (totem) {
                s.add("retotS", (now - s.popAt) / 1e6);
                s.add("retotN", 1);
                s.popAt = 0;
            } else if (now - s.popAt > RETOTEM_GIVE_UP_NS) {
                s.add("retotMiss", 1);
                s.popAt = 0;
            }
        }
    }

    /** An ender pearl thrown: how long after they were last hurt / last hit someone (if within 10 s). */
    public void pearl(UUID id, long now) {
        Sums s = of(id);
        synchronized (s) {
            s.add("pearlN", 1);
            if (s.lastHurt != 0 && now - s.lastHurt <= EXCHANGE_NS) {
                s.add("pearlHurtS", (now - s.lastHurt) / 1e6);
                s.add("pearlHurtN", 1);
            }
        }
    }

    /** A golden apple eaten at this much health (hearts). */
    public void gapple(UUID id, double hearts, long now) {
        Sums s = of(id);
        synchronized (s) {
            s.add("gapN", 1);
            s.add("gapHpS", hearts);
            if (s.lastHurt != 0 && now - s.lastHurt <= EXCHANGE_NS) {
                s.add("gapHurtS", (now - s.lastHurt) / 1e6);
                s.add("gapHurtN", 1);
            }
        }
    }

    /** Main thread, now and then: closes exchanges that went quiet so their last combo counts. */
    public void sweep(long now) {
        for (Iterator<Exchange> it = exchanges.values().iterator(); it.hasNext(); ) {
            Exchange ex = it.next();
            if (now - ex.last > EXCHANGE_NS) {
                close(ex);
                it.remove();
            }
        }
    }

    private void close(Exchange ex) {
        combo(ex);
    }

    // the run of hits that just ended
    private void combo(Exchange ex) {
        if (ex.streakBy == null || ex.streak <= 0) {
            return;
        }
        Sums s = of(ex.streakBy);
        synchronized (s) {
            s.add("comboS", ex.streak);
            s.add("comboN", 1);
            if (ex.streak > s.x.getOrDefault("comboMax", 0.0)) {
                s.x.put("comboMax", (double) ex.streak);
            }
        }
        ex.streak = 0;
        ex.streakBy = null;
    }

    // ---------------------------------------------------------------- scan thread

    /** Everything since the last drain for this player, then starts over (null if nothing). */
    public Map<String, Double> drain(UUID id) {
        Sums s = sums.get(id);
        if (s == null) {
            return null;
        }
        synchronized (s) {
            if (s.x.isEmpty()) {
                return null;
            }
            Map<String, Double> out = new HashMap<>(s.x);
            s.x.clear();
            return out;
        }
    }

    /** Forget a player who left (their unsent sums too). */
    public void forget(UUID id) {
        sums.remove(id);
    }
}
