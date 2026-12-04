package dev.grimml.detect.config;

import dev.grimml.detect.GrimMLDetector;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.configuration.file.YamlConfiguration;

/**
 * Every config.yml GrimML ever shipped (v0, v1, v3, v4 from git history, in test resources) updates to the bundled
 * template with the server's values kept, and broken files are repaired or left alone.
 */
public final class ConfigUpdateSelfCheck {

    private static final int V = GrimMLDetector.CONFIG_VERSION;
    private static String template;

    public static void main(String[] args) throws Exception {
        template = ConfigUpdate.normalise(res("/config.yml"));
        YamlConfiguration def = yaml(template);
        check(def.getInt("config-version") == V, "bundled config.yml has config-version " + V);

        // the current file: nothing to do
        var same = ConfigUpdate.run(template, template, V);
        check(same.updated() == null && same.fixes().isEmpty(), "current config left alone: " + same.fixes());

        for (String v : List.of("v0", "v1", "v3", "v4")) {
            // a server that changed a few values and wrote its own punishment group, with a comment
            String old = ConfigUpdate.normalise(res("/config-history/" + v + ".yml"))
                    .replace("min-attacks: 2", "min-attacks: 3")
                    .replace("console: true", "console: false");
            if (old.contains("  groups:\n")) {
                old = old.replace("  groups:\n", "  groups:\n    # our own group\n    staff-watch:\n"
                        + "      checks: [MLKillAura]\n      at-violations:\n        2:\n          - \"say %player%\"\n");
            }
            var r = ConfigUpdate.run(old, template, V);
            check(r.unreadable() == null && r.updated() != null && r.upgraded(), v + " updates: " + r);
            YamlConfiguration in = yaml(ConfigUpdate.normalise(old));
            YamlConfiguration out = yaml(r.updated());
            check(out.getInt("config-version") == V, v + " -> version " + V);
            check(out.getInt("scan.min-attacks") == 3 && !out.getBoolean("alerts.console"), v + " keeps changed values");
            for (String k : def.getKeys(true)) {
                check(out.contains(k) || k.startsWith("punishments.groups."), v + " gains " + k);
            }
            for (String k : in.getKeys(true)) {
                if (in.isConfigurationSection(k) || k.equals("config-version") || k.startsWith("punishments.")
                        || ConfigUpdate.RENAMED.containsKey(k) || k.equals("alerts.format")) {
                    continue;
                }
                check(String.valueOf(in.get(k)).equals(String.valueOf(out.get(k))), v + " keeps " + k + ": "
                        + in.get(k) + " -> " + out.get(k));
            }
            check(r.updated().contains("  # When a block or fight ends it alerts only if the flagged share"),
                    v + " new settings come with their comments");
            check(r.updated().contains("judge-z: 1.64"), v + " new settings have their defaults");
            if (old.contains("staff-watch")) {
                check(r.updated().contains("    # our own group\n    staff-watch:"), v + " own group kept with its comment");
                check(out.getStringList("punishments.groups.staff-watch.checks").equals(List.of("MLKillAura")),
                        v + " own group readable");
                check(out.getConfigurationSection("punishments.groups").getKeys(false)
                        .equals(in.getConfigurationSection("punishments.groups").getKeys(false)),
                        v + " no default groups added back");
            }
            var again = ConfigUpdate.run(r.updated(), template, V);
            check(again.updated() == null, v + " updated file is stable: " + again.fixes());
        }

        // v0: renamed keys and the old punishment layout
        String v0 = ConfigUpdate.normalise(res("/config-history/v0.yml")).replace("webhook-url: \"\"", "webhook-url: \"https://example.test/hook\"");
        var r0 = ConfigUpdate.run(v0, template, V);
        YamlConfiguration o0 = yaml(r0.updated());
        check("https://example.test/hook".equals(o0.getString("webhook.url")), "alerts.webhook-url moved to webhook.url");
        check(!o0.contains("alerts.webhook-url"), "old key gone");
        check(o0.getStringList("punishments.groups.all.checks").equals(List.of("*"))
                && o0.isList("punishments.groups.all.at-violations.3"), "flat at-violations -> groups.all");
        check(o0.getString("alerts.format", "").contains("%player%"), "empty alerts.format -> the default format");

        // repairs
        String broken = template
                .replace("  interval-ms: 2000", "\tinterval-ms: 2000")                       // tab indent
                .replace("prefix: \"&bGrimML &8»\"", "prefix: &bMyServer &8»")              // & read as an anchor
                .replace("min-attacks: 2 ", "min-attacks: \"3\" ")                           // number as text
                .replace("update-checker: true", "update-checker: yes please")               // not a boolean
                .replace("console: true", "console: \"off\"")                                // boolean as text
                .replace("judge-z: 1.64", "judge-z: -2")                                     // out of range
                .replace("fight-min-windows: 20 ", "fight-min-windows: 20.6 ")               // not whole
                .replace("background: \"40000000\"", "background: \"zzz\"")                  // not hex
                .replace("click-command: \"/tp %player%\"", "click-command: \"/tp %player%\"\n  clik-sound: true")
                .replace("    min: 10\n    max: 45", "    min: 60\n    max: 5")                // min > max
                .replaceAll("  hover:\n(    - [^\n]*\n)+", "  hover: \"&bjust one line\"\n");
        var rb = ConfigUpdate.run(broken.replace("\n", "\r\n"), template, V);
        check(rb.unreadable() == null && rb.updated() != null && !rb.upgraded(), "broken file repaired: " + rb);
        YamlConfiguration ob = yaml(rb.updated());
        check(ob.getLong("scan.interval-ms") == 2000, "tab fixed");
        check("&bMyServer &8»".equals(ob.getString("alerts.prefix")), "colour code quoted: " + ob.getString("alerts.prefix"));
        check(ob.get("scan.min-attacks") instanceof Integer && ob.getInt("scan.min-attacks") == 3, "\"3\" -> 3");
        check(ob.getBoolean("update-checker"), "unreadable boolean -> default");
        check(!ob.getBoolean("alerts.console"), "\"off\" -> false");
        check(ob.getDouble("scan.judge-z") == 0.0, "-2 clamped to 0");
        check(ob.getInt("scan.fight-min-windows") == 21, "20.6 -> 21");
        check("40000000".equals(ob.getString("overlay.background")), "bad colour -> default");
        check(!ob.contains("alerts.clik-sound"), "typo removed");
        check(rb.fixes().stream().anyMatch(f -> f.contains("clik-sound")), "typo reported: " + rb.fixes());
        check(ob.getInt("punishments.delay-seconds.min") == 5 && ob.getInt("punishments.delay-seconds.max") == 60,
                "delay min/max swapped");
        check(ob.getStringList("alerts.hover").equals(List.of("&bjust one line")), "one line -> list");
        check(!rb.updated().contains("\r"), "line endings normalised");
        var rb2 = ConfigUpdate.run(rb.updated(), template, V);
        check(rb2.updated() == null, "repaired file is stable: " + rb2.fixes());

        // a file that cannot be repaired is never touched
        var bad = ConfigUpdate.run("scan:\n  interval-ms: [1, 2\nalerts: {\n", template, V);
        check(bad.unreadable() != null && bad.updated() == null, "unreadable file left alone: " + bad);

        // newer than this plugin: left alone
        var newer = ConfigUpdate.run(template.replace("config-version: " + V, "config-version: " + (V + 1)), template, V);
        check(newer.updated() == null && !newer.notes().isEmpty(), "newer config left alone");

        // empty file: becomes the template
        var empty = ConfigUpdate.run("", template, V);
        check(empty.updated() != null && yaml(empty.updated()).getKeys(true).equals(def.getKeys(true)), "empty file");

        // the file on disk: backup and write
        var dir = Files.createTempDirectory("grimml-config");
        Files.writeString(dir.resolve("config.yml"), res("/config-history/v4.yml"));
        List<String> log = new ArrayList<>();
        var logger = java.util.logging.Logger.getAnonymousLogger();
        logger.setUseParentHandlers(false);
        logger.addHandler(new java.util.logging.Handler() {
            @Override
            public void publish(java.util.logging.LogRecord rec) {
                log.add(rec.getMessage());
            }

            @Override
            public void flush() {
            }

            @Override
            public void close() {
            }
        });
        String summary = ConfigFile.update(dir, stream("/config.yml"), V, logger);
        check(summary != null && Files.exists(dir.resolve("config_backup_v4.yml")), "backup written: " + summary);
        check(Files.readString(dir.resolve("config_backup_v4.yml")).equals(res("/config-history/v4.yml")), "backup exact");
        check(yaml(Files.readString(dir.resolve("config.yml"))).getInt("config-version") == V, "file updated");
        check(ConfigFile.update(dir, stream("/config.yml"), V, logger) == null, "second start: nothing to do");
        check(!Files.exists(dir.resolve("config.yml.tmp")), "no temp file left");
        System.out.println("config update: all checks passed (" + log.size() + " log lines)");
    }

    private static String res(String name) throws IOException {
        try (InputStream in = stream(name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static InputStream stream(String name) {
        InputStream in = ConfigUpdateSelfCheck.class.getResourceAsStream(name);
        if (in == null) {
            throw new AssertionError("missing resource " + name);
        }
        return in;
    }

    private static YamlConfiguration yaml(String text) throws Exception {
        YamlConfiguration y = new YamlConfiguration();
        y.loadFromString(text);
        return y;
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
