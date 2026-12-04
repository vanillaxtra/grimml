package dev.grimml.detect.grim;

import java.time.Duration;
import java.util.List;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/** [kick] / [ban] parsing, the screen text, and the reason other plugins get. No server needed. */
public final class SanctionsSelfCheck {

    public static void main(String[] args) {
        // actions
        check(Sanctions.handles("[kick]") && Sanctions.handles(" [ban] ") && Sanctions.handles("[BAN 7d]")
                && Sanctions.handles("[ban 30 m]"), "actions recognised");
        check(!Sanctions.handles("ban %player% x") && !Sanctions.handles("[ban] extra") && !Sanctions.handles("[ban 7y]")
                && !Sanctions.handles("[mute]"), "anything else stays a console command");
        var a = Sanctions.parse("[ban 7d]");
        check(a.ban() && a.duration().equals(Duration.ofDays(7)) && a.length().equals("7d"), "ban 7d: " + a);
        check(Sanctions.parse("[ban 2w]").duration().equals(Duration.ofDays(14)), "weeks");
        check(Sanctions.parse("[ban]").duration() == null && !Sanctions.parse("[kick]").ban(), "permanent ban, kick");

        // expiry text
        check(Sanctions.expires(null).equals("never"), "permanent");
        check(Sanctions.expires(Duration.ofDays(6).plusHours(23).plusMinutes(10)).equals("in 6d 23h"), "days");
        check(Sanctions.expires(Duration.ofMinutes(90)).equals("in 1h 30m"), "hours");
        check(Sanctions.expires(Duration.ofSeconds(5)).equals("in 1m"), "under a minute rounds up");

        // the screen as the default config writes it
        var s = new Sanctions.Settings("auto", "Unfair advantage: <check>", "<reason> (GrimML)",
                "<gray>Think this is a mistake? Contact the server staff.",
                List.of("<aqua><bold>GrimML</bold></aqua>", "", "<white>You were kicked from this server",
                        "<gray>Reason: <red><reason>", "", "<appeal>"),
                List.of("<aqua><bold>GrimML</bold></aqua>", "", "&fYou are banned from this server",
                        "<gray>Reason: <red><reason>", "<gray>Ban ends: <white><expires>", "", "<appeal>"));
        String reason = Sanctions.reason(s, "Kill Aura");
        check(reason.equals("Unfair advantage: Kill Aura"), "reason: " + reason);
        String ban = plain(Sanctions.screen(s.ban(), s, reason, Duration.ofDays(7), "Steve"));
        check(ban.equals("GrimML\n\nYou are banned from this server\nReason: Unfair advantage: Kill Aura\n"
                + "Ban ends: in 7d\n\nThink this is a mistake? Contact the server staff."), "ban screen:\n" + ban);
        String kick = plain(Sanctions.screen(s.kick(), s, reason, null, "Steve"));
        check(kick.startsWith("GrimML\n\nYou were kicked") && kick.contains("Reason: Unfair advantage: Kill Aura"),
                "kick screen:\n" + kick);
        // a value can never open a tag: a reason saved by someone else with <red> or &c stays text
        String odd = plain(Sanctions.screen(List.of("<reason>"), s, "<red>x</red>", null, "<b>"));
        check(odd.equals("<red>x</red>"), "reason inserted as text: " + odd);
        // colour codes in the reason setting are not saved with the ban
        var coloured = new Sanctions.Settings("auto", "&cUnfair <b>advantage</b>: <check>", "<reason>", "", List.of(),
                List.of());
        check(Sanctions.reason(coloured, "Aim Assist").equals("Unfair advantage: Aim Assist"),
                "plain reason: " + Sanctions.reason(coloured, "Aim Assist"));
        System.out.println("sanctions: all checks passed");
    }

    private static String plain(net.kyori.adventure.text.Component c) {
        return PlainTextComponentSerializer.plainText().serialize(c);
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
