package dev.grimml.detect.grim;

import com.destroystokyo.paper.profile.PlayerProfile;
import java.time.Duration;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Locale;
import java.util.UUID;
import java.util.logging.Logger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.BanEntry;
import org.bukkit.BanList;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerPreLoginEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * The [kick] and [ban] actions in punishment groups, and the GrimML kick/ban screen.
 *
 * <p>[kick] and [ban] (or [ban 7d]) go to LiteBans or AdvancedBan when one is installed, so they are in its history
 * and its /unban works; GrimML swaps the plugin's kick screen for its own in PlayerKickEvent (and kicks the player
 * itself if the plugin has not within 5 s). Without one, bans go to the server's own ban list (vanilla /pardon and
 * /banlist, EssentialsX). Either way the player sees GrimML's screen. A player banned in the server's ban list by GrimML sees the
 * same screen when they try to rejoin; every other ban keeps its own screen.
 */
public final class Sanctions implements Listener {

    public static final String SOURCE = "GrimML";
    static final Pattern ACTION = Pattern.compile("(?i)\\[\\s*(kick|ban)(?:\\s+(\\d+)\\s*([smhdw]))?\\s*]");
    private static final List<String> ADVANCEDBAN = List.of("AdvancedBan", "AdvancedBanZ", "AdvancedBanX", "AdvancedBanC");

    /**
     * @param banPlugin      auto, litebans, advancedban or server
     * @param reason         one line, plain: the ban reason saved by the ban plugin or ban list (&lt;check&gt; allowed)
     * @param externalReason the reason LiteBans / AdvancedBan get (&lt;reason&gt;, &lt;check&gt; allowed)
     * @param appeal         MiniMessage, shown as &lt;appeal&gt;
     * @param kick           kick screen lines (MiniMessage or &amp; colours)
     * @param ban            ban screen lines
     */
    public record Settings(String banPlugin, String reason, String externalReason, String appeal, List<String> kick,
                           List<String> ban) {
    }

    /** A parsed action: kick, or ban for a duration (null = permanent). */
    record Action(boolean ban, Duration duration, String length) {
    }

    private final org.bukkit.plugin.Plugin plugin;
    private final Logger log;
    private volatile Settings settings;
    // players a ban plugin is about to kick for GrimML -> the screen to show instead of theirs (main thread)
    private final Map<UUID, Component> pending = new HashMap<>();

    public Sanctions(org.bukkit.plugin.Plugin plugin, Settings settings) {
        this.plugin = plugin;
        this.log = plugin.getLogger();
        this.settings = settings;
    }

    public void settings(Settings s) {
        this.settings = s;
    }

    /** True when cmd is [kick], [ban] or [ban &lt;time&gt;] (not a console command). */
    public static boolean handles(String cmd) {
        return ACTION.matcher(cmd.trim()).matches();
    }

    static Action parse(String cmd) {
        Matcher m = ACTION.matcher(cmd.trim());
        if (!m.matches()) {
            return null;
        }
        boolean ban = m.group(1).equalsIgnoreCase("ban");
        if (m.group(2) == null) {
            return new Action(ban, null, null);
        }
        long n = Long.parseLong(m.group(2));
        Duration d = switch (m.group(3).toLowerCase(Locale.ROOT)) {
            case "s" -> Duration.ofSeconds(n);
            case "m" -> Duration.ofMinutes(n);
            case "h" -> Duration.ofHours(n);
            case "d" -> Duration.ofDays(n);
            default -> Duration.ofDays(7 * n);
        };
        return new Action(ban, d, n + m.group(3).toLowerCase(Locale.ROOT));
    }

    /** Main thread. Runs one action for a player (who may have left during the punishment delay). */
    public void run(String cmd, UUID uuid, String name, String check) {
        Action a = parse(cmd);
        if (a == null) {
            return;
        }
        Settings s = settings;
        String reason = reason(s, check);
        Player online = Bukkit.getPlayer(uuid);
        String what = a.ban() ? "ban" : "kick";
        if (!a.ban() && online == null) {
            log.info(name + " left before the kick");
            return;
        }
        Component screen = a.ban() ? screen(s.ban(), s, reason, a.duration(), name) : screen(s.kick(), s, reason, null, name);
        String backend = backend(s.banPlugin());
        if (backend.equals("server")) {
            if (a.ban()) {
                BanList<PlayerProfile> list = Bukkit.getBanList(io.papermc.paper.ban.BanListType.PROFILE);
                list.addBan(Bukkit.createProfile(uuid, name), reason, a.duration(), SOURCE);
            }
            if (online != null) {
                online.kick(screen);
            }
            log.info(what + " " + name + (a.ban() ? " in the server ban list for " + length(a) : "") + " (" + reason + ")");
            return;
        }
        // LiteBans / AdvancedBan record it and remove the player; onKick swaps their screen for GrimML's
        if (online != null) {
            pending.put(uuid, screen);
        }
        String label = a.ban() ? (a.duration() == null ? "ban" : "tempban") : "kick";
        String command = command(backend, label, name, a.length(),
                s.externalReason().replace("<reason>", reason).replace("<check>", check));
        log.info(what + " " + name + " with " + backend + ": " + command);
        try {
            if (!Bukkit.dispatchCommand(Bukkit.getConsoleSender(), command)) {
                log.warning(backend + " did not take the command: " + command);
            }
        } catch (RuntimeException e) {
            log.warning(backend + " command failed: " + command + " (" + e.getMessage() + ")");
        }
        if (online != null) { // the plugin kicks a moment later (after its database), or not at all (network-wide setups)
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                Component left = pending.remove(uuid);
                Player p = Bukkit.getPlayer(uuid);
                if (left != null && p != null) {
                    p.kick(left);
                    log.info(backend + " did not remove " + name + " within 5 s; GrimML kicked them");
                }
            }, 100L);
        }
    }

    // "litebans:tempban Steve 7d Unfair advantage: Kill Aura (GrimML)"; namespaced so EssentialsX or vanilla
    // /ban cannot take it
    private static String command(String backend, String label, String name, String length, String reason) {
        String ns = backend.toLowerCase(Locale.ROOT);
        return (Bukkit.getCommandMap().getCommand(ns + ":" + label) != null ? ns + ":" : "") + label + " " + name
                + (length == null ? "" : " " + length) + " " + reason;
    }

    /** A kick of a player GrimML is punishing (by LiteBans, AdvancedBan or anyone) shows GrimML's screen. */
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onKick(PlayerKickEvent e) {
        Component screen = pending.remove(e.getPlayer().getUniqueId());
        if (screen != null) {
            e.reason(screen);
        }
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent e) {
        pending.remove(e.getPlayer().getUniqueId());
    }

    /** The plugin that stores bans: LiteBans, an AdvancedBan build, or "server" (the server's own ban list). */
    static String backend(String setting) {
        String want = setting == null ? "auto" : setting.trim().toLowerCase(Locale.ROOT);
        var pm = Bukkit.getPluginManager();
        if ((want.equals("auto") || want.equals("litebans")) && pm.isPluginEnabled("LiteBans")) {
            return "LiteBans";
        }
        if (want.equals("auto") || want.equals("advancedban")) {
            for (String n : ADVANCEDBAN) {
                if (pm.isPluginEnabled(n)) {
                    return n;
                }
            }
        }
        return "server";
    }

    /** A GrimML ban in the server's ban list shows GrimML's screen on rejoin; other bans are left alone. */
    @EventHandler(priority = EventPriority.HIGH)
    public void onPreLogin(AsyncPlayerPreLoginEvent e) {
        var result = e.getLoginResult();
        if (result != AsyncPlayerPreLoginEvent.Result.ALLOWED && result != AsyncPlayerPreLoginEvent.Result.KICK_BANNED) {
            return;
        }
        BanEntry<PlayerProfile> entry;
        try {
            BanList<PlayerProfile> list = Bukkit.getBanList(io.papermc.paper.ban.BanListType.PROFILE);
            entry = list.getBanEntry(e.getPlayerProfile());
        } catch (RuntimeException ex) {
            return; // the server's own check still runs after this
        }
        if (entry == null || !SOURCE.equals(entry.getSource())) {
            return;
        }
        Date end = entry.getExpiration();
        if (end != null && end.getTime() <= System.currentTimeMillis()) {
            return;
        }
        Settings s = settings;
        Duration left = end == null ? null : Duration.ofMillis(end.getTime() - System.currentTimeMillis());
        String reason = entry.getReason() == null ? reason(s, "?") : entry.getReason();
        e.disallow(AsyncPlayerPreLoginEvent.Result.KICK_BANNED, screen(s.ban(), s, reason, left, e.getName()));
    }

    // ---- text

    static String reason(Settings s, String check) {
        return plain(s.reason().replace("<check>", check));
    }

    /** The screen: lines joined, MiniMessage and &amp; colours; inserted values never open a tag. */
    static Component screen(List<String> lines, Settings s, String reason, Duration left, String player) {
        TagResolver tags = TagResolver.resolver(
                Placeholder.unparsed("reason", reason),
                Placeholder.unparsed("player", player == null ? "" : player),
                Placeholder.unparsed("expires", expires(left)),
                Placeholder.component("appeal", GrimBridge.colour(s.appeal())));
        return MiniMessage.miniMessage().deserialize(GrimBridge.legacyToMini(String.join("\n", lines)), tags);
    }

    /** "never" for a permanent ban, else "in 6d 23h". */
    static String expires(Duration left) {
        if (left == null) {
            return "never";
        }
        long m = Math.max(1, (left.toSeconds() + 59) / 60);
        long d = m / 1440;
        long h = m % 1440 / 60;
        long min = m % 60;
        if (d > 0) {
            return "in " + d + "d" + (h > 0 ? " " + h + "h" : "");
        }
        if (h > 0) {
            return "in " + h + "h" + (min > 0 ? " " + min + "m" : "");
        }
        return "in " + min + "m";
    }

    private static String length(Action a) {
        return a.length() == null ? "ever" : a.length();
    }

    // colour codes and tags removed: ban lists and other plugins get plain text
    static String plain(String text) {
        return PlainTextComponentSerializer.plainText().serialize(GrimBridge.colour(text)).replace('\n', ' ').trim();
    }
}
