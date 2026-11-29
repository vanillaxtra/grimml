package dev.grimml.grim;

import ac.grim.grimac.api.AbstractCheck;
import ac.grim.grimac.api.GrimAPIProvider;
import ac.grim.grimac.api.GrimAbstractAPI;
import ac.grim.grimac.api.GrimUser;
import ac.grim.grimac.api.event.EventBus;
import ac.grim.grimac.api.event.events.FlagEvent;
import ac.grim.grimac.api.event.events.GrimPlayerSetbackEvent;
import ac.grim.grimac.api.plugin.GrimPlugin;
import dev.grimml.GrimMLPlugin;
import dev.grimml.buffer.PlayerRingBuffer;
import dev.grimml.clock.TickClock;
import dev.grimml.format.BinaryFormat;
import dev.grimml.format.RecordTypes;
import org.bukkit.entity.Player;

public final class GrimFlagHook {

    private final GrimMLPlugin plugin;
    private final TickClock clock;
    private final GrimCheckCatalog catalog;
    private final FlagQueue flags;
    private GrimPlugin grim;
    private GrimAbstractAPI api;
    private final java.util.Set<Integer> announced = java.util.concurrent.ConcurrentHashMap.newKeySet();

    public GrimFlagHook(GrimMLPlugin plugin, TickClock clock, GrimCheckCatalog catalog, FlagQueue flags) {
        this.plugin = plugin;
        this.clock = clock;
        this.catalog = catalog;
        this.flags = flags;
    }

    public void disable() {
        GrimAbstractAPI current = api;
        GrimPlugin owner = grim;
        if (current == null || owner == null) {
            return;
        }
        try {
            current.getEventBus().unregisterAllListeners(owner);
        } catch (RuntimeException | LinkageError e) {
            plugin.getLogger().fine("grim listeners already gone: " + e.getMessage());
        }
    }

    public void enable() {
        try {
            api = GrimAPIProvider.get();
            grim = api.getGrimPlugin(plugin);
            EventBus bus = api.getEventBus();
            // schema 4: Grim consumes its transaction replies before our PacketEvents listener sees them, so the
            // pong half of each round trip comes from Grim. Fired on the player's netty thread (the ring's writer).
            // No nextOrder: pongs never opened frame ticks in schema 3 recordings either.
            bus.get(ac.grim.grimac.api.event.events.GrimTransactionReceivedEvent.class).onTransactionReceived(grim, (user, id, flag, time) -> {
                try {
                    PlayerRingBuffer buf = plugin.registry().get(user.getUniqueId());
                    if (buf != null) {
                        long nanos = System.nanoTime();
                        int tick = clock.tick();
                        buf.writeEvent(RecordTypes.RTT, tick, clock.nsOffset(nanos), buf.peekOrder(), nanos,
                                id, buf.lastRttMs, 1, flag ? 1 : 0, 0, 0);
                    }
                } catch (Throwable ignored) {
                    // never break Grim's packet handling
                }
            });
            bus.get(FlagEvent.class).onFlag(grim, (user, check, verbose, cancelled) -> {
                try {
                    String name = check.getCheckName();
                    catalog.learn(name);
                    PlayerRingBuffer buf = plugin.registry().get(user.getUniqueId());
                    if (buf == null) {
                        return cancelled;
                    }
                    int checkHash = BinaryFormat.hashCheckName(name);
                    long nanos = System.nanoTime();
                    int tick = clock.tick();
                    int ord = buf.nextOrder(tick);
                    int vl = (int) check.getViolations();
                    buf.writeEvent(RecordTypes.GRIM_FLAG, tick, clock.nsOffset(nanos), ord, nanos,
                            checkHash, vl, 0, 0, 0, 0);
                    buf.markCombat(nanos, plugin.config().postCombatSeconds() * 1_000_000_000L, RecordTypes.TRIGGER_FLAG);
                    // hash -> name only needs writing once per run. one line per flag flooded the session
                    // index during flag bursts and pushed mark/join lines out of its queue
                    if (announced.add(checkHash)) {
                        plugin.writer().enqueueSessionLine("grim " + Integer.toHexString(checkHash) + " " + name);
                    }
                    if (flags != null) {
                        flags.offer(buf.anonPlayerId, buf.sessionId, checkHash, tick, nanos,
                                buf.pingMs, buf.jitterMs, buf.validityIn(nanos - 5_000_000_000L, nanos), cancelled ? 1 : 0,
                                buf.sessionStartNanos, buf.lastTeleportNanos, buf.lastWorldNanos,
                                buf.lastRespawnNanos, buf.lastSetbackNanos);
                    }
                } catch (Throwable t) {
                    plugin.getLogger().warning("grim flag hook error: " + t.getMessage());
                }
                return cancelled;
            });
            try {
                bus.get(GrimPlayerSetbackEvent.class).onPlayerSetback(grim, (user, flags, x, y, z, t) -> {
                    PlayerRingBuffer buf = plugin.registry().get(user.getUniqueId());
                    if (buf == null) {
                        return;
                    }
                    long nanos = System.nanoTime();
                    int tick = clock.tick();
                    buf.orValidity(RecordTypes.VALID_SETBACK);
                    buf.writeEvent(RecordTypes.SETBACK, tick, clock.nsOffset(nanos), buf.nextOrder(tick), nanos,
                            flags, (int) (x * 1000), (int) (y * 1000), (int) (z * 1000), 0, 0);
                });
            } catch (Throwable ignored) {
            }
        } catch (NoClassDefFoundError | IllegalStateException ignored) {
            plugin.getLogger().info("grim not present; flag labels disabled");
        }
    }

    // main thread only grim getGrimUser takes a player
    public void seedPlayer(Player player) {
        if (api == null || player == null) {
            return;
        }
        try {
            GrimUser user = api.getGrimUser(player.getUniqueId());
            if (user == null) {
                return;
            }
            for (AbstractCheck check : user.getChecks()) {
                catalog.learn(check.getCheckName());
            }
        } catch (Throwable ignored) {
        }
    }

    public boolean active() {
        return grim != null;
    }
}
