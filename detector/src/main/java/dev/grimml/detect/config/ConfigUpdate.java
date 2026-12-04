package dev.grimml.detect.config;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.InvalidConfigurationException;
import org.bukkit.configuration.file.YamlConfiguration;

/**
 * Brings a server's config.yml up to the bundled template and repairs what it can, without losing the server's values
 * or the template's comments.
 *
 * <ol>
 *   <li>Repairs YAML that does not load: tab indents, and values starting with & % @ ` or * (colour codes and
 *       placeholders that YAML reads as anchors, aliases or reserved characters) are quoted.</li>
 *   <li>Moves settings that were renamed (config files from before config-version 1).</li>
 *   <li>Fixes values of the wrong type ("2000" for a number, "yes" for true/false, one line where a list goes) and
 *       numbers out of range; values it cannot use go back to the default, with a warning.</li>
 *   <li>Writes every value into the template text: new settings arrive with their comments, removed ones go.
 *       punishments.groups is copied line for line, because its group names are the server's own.</li>
 * </ol>
 * Pure: text in, text and report out. {@link ConfigFile} does the file, the backup and the log.
 */
public final class ConfigUpdate {

    public static final String VERSION_KEY = "config-version";
    /** sections whose keys the server names: copied whole, never filled from the template */
    static final Set<String> FREE_FORM = Set.of("punishments.groups");

    /** old path -> new path (config files before config-version 1) */
    static final Map<String, String> RENAMED = Map.of(
            "alerts.webhook-url", "webhook.url",
            "alerts.use-grim-webhook", "webhook.use-grim-webhook");

    /** path -> {min, max}: numbers outside are moved to the nearest end */
    static final Map<String, double[]> RANGES = ranges();

    private static final Pattern HEX8 = Pattern.compile("#?[0-9a-fA-F]{8}");
    private static final Pattern HEX6 = Pattern.compile("#?[0-9a-fA-F]{6}");
    /** path -> pattern a string value must match */
    static final Map<String, Pattern> FORMATS = Map.of(
            "overlay.background", HEX8,
            "webhook.embed-color", HEX6,
            "webhook.punishments.embed-color", HEX6,
            "punishments.screen.ban-plugin", Pattern.compile("(?i)auto|litebans|advancedban|server"));

    // a key or list item whose plain value starts with a character YAML does not allow there
    private static final Pattern RISKY = Pattern.compile("^(\\s*(?:-\\s+|[^#\\s-][^:#]*:\\s+))([&%@`*][^\\n]*)$");

    private ConfigUpdate() {
    }

    /**
     * @param text      the server's config.yml (null or blank = none)
     * @param fixes     what was repaired or changed, one line each (the file must be rewritten)
     * @param notes     information only (nothing in the file is wrong)
     * @param updated   the new file text, null when the file should stay as it is
     * @param unreadable why the file could not be read even after repairs, else null (then updated is null)
     */
    public record Result(int fromVersion, int toVersion, String updated, List<String> fixes, List<String> notes,
                         String unreadable) {
        public boolean upgraded() {
            return updated != null && fromVersion < toVersion;
        }
    }

    public static Result run(String text, String templateText, int target) {
        List<String> fixes = new ArrayList<>();
        List<String> notes = new ArrayList<>();
        String template = normalise(templateText);
        YamlConfiguration defaults = new YamlConfiguration();
        try {
            defaults.loadFromString(template);
        } catch (InvalidConfigurationException e) {
            throw new IllegalStateException("bundled config.yml does not load", e);
        }

        // 1. load, repairing what YAML refuses
        String src = normalise(text == null ? "" : text);
        YamlConfiguration user = new YamlConfiguration();
        String loadError = load(user, src);
        if (loadError != null) {
            String repaired = repair(src, fixes);
            YamlConfiguration again = new YamlConfiguration();
            String error = repaired.equals(src) ? loadError : load(again, repaired);
            if (error != null) {
                return new Result(0, target, null, List.of(), notes, error);
            }
            src = repaired;
            user = again;
        } else {
            String repaired = repair(src, fixes); // loads, but `prefix: &bName` silently loses its text to an anchor
            if (!repaired.equals(src)) {
                YamlConfiguration again = new YamlConfiguration();
                if (load(again, repaired) == null) {
                    src = repaired;
                    user = again;
                } else {
                    fixes.clear();
                }
            }
        }
        int from = user.getInt(VERSION_KEY, 0);
        if (from > target) {
            notes.add("config.yml is version " + from + ", newer than this GrimML (" + target
                    + "): left as it is; settings this version does not know are ignored.");
            return new Result(from, target, null, List.of(), notes, null);
        }
        List<String> srcLines = Arrays.asList(src.split("\n", -1));

        // 2. the server's values by path (leaves only), renamed paths moved
        Map<String, Object> values = new LinkedHashMap<>();
        for (String k : user.getKeys(true)) {
            if (!user.isConfigurationSection(k) && !k.equals(VERSION_KEY) && !underFreeForm(k)) {
                values.put(k, user.get(k));
            }
        }
        for (var r : RENAMED.entrySet()) {
            if (values.containsKey(r.getKey())) {
                Object v = values.remove(r.getKey());
                if (!values.containsKey(r.getValue())) {
                    values.put(r.getValue(), v);
                    fixes.add(r.getKey() + " is now " + r.getValue() + " (moved, value kept)");
                } else {
                    fixes.add(r.getKey() + " removed: " + r.getValue() + " is set already");
                }
            }
        }
        if ("".equals(values.get("alerts.format"))) {
            values.remove("alerts.format");
            fixes.add("alerts.format was empty (once meant \"use Grim's format\"): now GrimML's default format");
        }
        if (from >= 1 && from < 6 && user.isConfigurationSection("punishments.groups")) {
            notes.add("punishments.weakest-fight (new, 0.35): a flagged ML fight now adds 0.35 to 1 violation by how "
                    + "clearly it was flagged, so weak flags take up to 3x longer to punish. Your punishment groups were "
                    + "kept; the new default thresholds (from 9 days of real-server data) are in the bundled config.yml: "
                    + "macro 5/20, aim-grid 10/25, kill-aura 4/15, aim 5/20, silent-aim kick 8.");
        }
        if (from < 3 && Boolean.TRUE.equals(values.get("axe-hold.enabled"))) { // default turned off after version 1
            notes.add("axe-hold.enabled is true in your config. It is off by default now, because strong legit players "
                    + "trip it in real duels; consider turning it off.");
        }

        // 3. free-form sections: the server's own lines
        Map<String, List<String>> raw = new LinkedHashMap<>();
        for (String path : FREE_FORM) {
            List<String> block = ConfigText.block(srcLines, path);
            if (block != null) {
                raw.put(path, ConfigText.reindent(block, templateIndent(template, path)));
            }
        }
        if (!raw.containsKey("punishments.groups") && user.isConfigurationSection("punishments.at-violations")) {
            raw.put("punishments.groups", oldPunishments(user.getConfigurationSection("punishments.at-violations"),
                    templateIndent(template, "punishments.groups")));
            values.keySet().removeIf(k -> k.startsWith("punishments.at-violations."));
            fixes.add("punishments.at-violations (old layout) moved to punishments.groups.all (checks: \"*\"), "
                    + "counted over every check as before");
        }

        // 4. types, ranges, formats; drop what is not a setting
        for (String path : new ArrayList<>(values.keySet())) {
            Object v = values.get(path);
            if (defaults.isConfigurationSection(path)) {
                values.remove(path);
                fixes.add(path + " should be a section of settings, not one value: its defaults are used");
                continue;
            }
            if (!defaults.contains(path)) {
                values.remove(path);
                fixes.add(path + " is not a GrimML setting" + suggestion(path, defaults) + ": removed");
                continue;
            }
            Object fixed = fix(path, v, defaults.get(path), fixes);
            if (fixed == null) {
                values.remove(path);
            } else {
                values.put(path, fixed);
            }
        }
        delayOrder(values, defaults, fixes);
        // a value equal to the default keeps the template's line as it is (its quoting and number format)
        values.entrySet().removeIf(e -> same(e.getValue(), defaults.get(e.getKey())));
        if (from < target && raw.containsKey("punishments.groups") && user.isConfigurationSection("punishments.groups")
                && !flat(user.getConfigurationSection("punishments.groups"))
                .equals(flat(defaults.getConfigurationSection("punishments.groups")))) {
            notes.add("punishments.groups is kept exactly as you have it. The default groups were re-tuned on "
                    + "real-server data since your version; compare with the config.yml in the jar if yours are "
                    + "still the old defaults.");
        }

        boolean changed = from < target || !fixes.isEmpty();
        if (!changed) {
            return new Result(from, target, null, List.of(), notes, null);
        }

        // 5. write into the template and prove the result reads back the same
        List<String> merged = ConfigText.merge(Arrays.asList(template.split("\n", -1)), values, raw);
        String out = String.join("\n", merged);
        YamlConfiguration check = new YamlConfiguration();
        String err = load(check, out);
        if (err != null) {
            return new Result(from, target, null, List.of(), notes,
                    "the updated config would not load (" + err + "); your file was left as it is");
        }
        for (var e : values.entrySet()) {
            if (!same(e.getValue(), check.get(e.getKey()))) {
                return new Result(from, target, null, List.of(), notes, "updating would change " + e.getKey()
                        + " (" + e.getValue() + " -> " + check.get(e.getKey()) + "); your file was left as it is");
            }
        }
        for (String path : raw.keySet()) {
            ConfigurationSection a = user.getConfigurationSection(path);
            ConfigurationSection b = check.getConfigurationSection(path);
            if (a != null && (b == null || !flat(a).equals(flat(b)))) {
                return new Result(from, target, null, List.of(), notes,
                        "updating would change " + path + "; your file was left as it is");
            }
        }
        if (check.getInt(VERSION_KEY, -1) != target) {
            throw new IllegalStateException("bundled config.yml has " + VERSION_KEY + " "
                    + check.getInt(VERSION_KEY, -1) + ", expected " + target);
        }
        return new Result(from, target, out.endsWith("\n") ? out : out + "\n", fixes, notes, null);
    }

    // ---- value fixes

    /** The value fixed to the default's type and range, or null to use the default. */
    static Object fix(String path, Object v, Object def, List<String> fixes) {
        if (def instanceof Boolean) {
            if (v instanceof Boolean) {
                return v;
            }
            String s = String.valueOf(v).trim().toLowerCase(Locale.ROOT);
            Boolean b = switch (s) {
                case "true", "yes", "on", "1", "enabled", "enable" -> true;
                case "false", "no", "off", "0", "disabled", "disable" -> false;
                default -> null;
            };
            fixes.add(path + ": '" + v + "' is not true/false, " + (b == null ? "default " + def + " used" : "set to " + b));
            return b;
        }
        if (def instanceof Number d) {
            Double n = v instanceof Number num ? num.doubleValue() : parse(String.valueOf(v));
            if (n == null || n.isNaN() || n.isInfinite()) {
                fixes.add(path + ": '" + v + "' is not a number, default " + d + " used");
                return null;
            }
            if (!(v instanceof Number)) {
                fixes.add(path + ": '" + v + "' written as text, now the number " + plain(n));
            }
            double[] r = RANGES.get(path);
            if (r != null && (n < r[0] || n > r[1])) {
                double c = Math.max(r[0], Math.min(r[1], n));
                fixes.add(path + ": " + plain(n) + " is outside " + plain(r[0]) + "-" + plain(r[1]) + ", set to " + plain(c));
                n = c;
            }
            boolean whole = d instanceof Integer || d instanceof Long;
            if (whole && n != Math.rint(n)) {
                fixes.add(path + ": " + plain(n) + " must be a whole number, set to " + Math.round(n));
            }
            if (whole) {
                long l = Math.round(n);
                return l >= Integer.MIN_VALUE && l <= Integer.MAX_VALUE ? (Object) (int) l : (Object) l;
            }
            return v instanceof Number num && num.doubleValue() == n ? v : n;
        }
        if (def instanceof List<?>) {
            if (v instanceof List<?> l) {
                return l;
            }
            fixes.add(path + ": one value where a list goes, made a one-line list");
            return List.of(String.valueOf(v));
        }
        if (def instanceof String) {
            if (v instanceof List<?> || v instanceof Map<?, ?>) {
                fixes.add(path + ": a list where one value goes, default used");
                return null;
            }
            String s = String.valueOf(v);
            Pattern p = FORMATS.get(path);
            if (p != null && !p.matcher(s).matches()) {
                fixes.add(path + ": '" + s + "' is not a valid value (default: " + def + "), default used");
                return null;
            }
            if (!(v instanceof String)) {
                return s; // e.g. url: 123 -> "123"; not worth a line
            }
            return v;
        }
        return v;
    }

    private static void delayOrder(Map<String, Object> values, YamlConfiguration defaults, List<String> fixes) {
        Object a = values.getOrDefault("punishments.delay-seconds.min", defaults.get("punishments.delay-seconds.min"));
        Object b = values.getOrDefault("punishments.delay-seconds.max", defaults.get("punishments.delay-seconds.max"));
        if (a instanceof Number min && b instanceof Number max && min.doubleValue() > max.doubleValue()) {
            values.put("punishments.delay-seconds.min", max);
            values.put("punishments.delay-seconds.max", min);
            fixes.add("punishments.delay-seconds: min " + min + " was above max " + max + ", swapped");
        }
    }

    private static Map<String, double[]> ranges() {
        Map<String, double[]> r = new LinkedHashMap<>();
        double big = Double.MAX_VALUE;
        r.put("window.frames", new double[]{32, 2000});
        r.put("models.check-every-minutes", new double[]{0, 10080});
        r.put("scan.interval-ms", new double[]{500, 60000});
        r.put("scan.min-attacks", new double[]{0, 1000});
        r.put("scan.min-frames", new double[]{0, 2000});
        r.put("scan.fight-gap-ms", new double[]{1000, 3600000});
        r.put("scan.fight-block-windows", new double[]{1, 100000});
        r.put("scan.fight-min-windows", new double[]{1, 100000});
        r.put("scan.early-alert-z", new double[]{0, 10});
        r.put("scan.early-alert-min-windows", new double[]{1, 100000});
        r.put("scan.window-overlap", new double[]{1, 16});
        r.put("scan.judge-z", new double[]{0, 10});
        r.put("aim-grid.legit-off-rate", new double[]{0.0001, 1});
        r.put("aim-grid.cheat-off-rate", new double[]{0.0001, 1});
        r.put("aim-grid.alert-score", new double[]{0, big});
        r.put("aim-grid.min-toward-bias", new double[]{0, 1});
        r.put("aim-grid.alert-cooldown-ms", new double[]{0, big});
        r.put("aim-grid.baseline-margin", new double[]{1, 100});
        r.put("aim-grid.baseline-max", new double[]{0, 1});
        r.put("aim-grid.baseline-samples", new double[]{0, 1000000});
        r.put("aim-grid.max-steps", new double[]{1, 10000});
        for (String s : List.of("lunge-rate.fast-ms", "lunge-rate.min-ms", "lunge-rate.window-ms",
                "lunge-rate.alert-cooldown-ms", "swap-order.window-ms")) {
            r.put(s, new double[]{0, big});
        }
        for (String s : List.of("lunge-rate.count", "lunge-hold.count", "lunge-hold.of", "swap-order.count",
                "axe-hold.count", "axe-hold.of", "combo-repeat.count", "combo-repeat.of")) {
            r.put(s, new double[]{1, 10000});
        }
        r.put("alerts.decay-per-minute", new double[]{0, big});
        r.put("alerts.sound.volume", new double[]{0, 10});
        r.put("alerts.sound.pitch", new double[]{0.5, 2});
        r.put("telemetry.upload-every-minutes", new double[]{5, 1440});
        r.put("history.keep-days", new double[]{1, 3650});
        r.put("history.on-join.max-minutes", new double[]{0, 10080});
        r.put("history.on-join.max-lines", new double[]{0, 100});
        r.put("overlay.height", new double[]{-5, 10});
        r.put("overlay.scale", new double[]{0.05, 10});
        r.put("overlay.max-lines", new double[]{1, 20});
        r.put("overlay.keep-minutes", new double[]{0, 1440});
        r.put("punishments.delay-seconds.min", new double[]{0, 3600});
        r.put("punishments.delay-seconds.max", new double[]{0, 3600});
        return Map.copyOf(r);
    }

    // ---- text repairs

    /** CRLF and a byte-order mark removed. */
    static String normalise(String s) {
        String t = s.startsWith("﻿") ? s.substring(1) : s;
        return t.replace("\r\n", "\n").replace('\r', '\n');
    }

    static String repair(String src, List<String> fixes) {
        String[] lines = src.split("\n", -1);
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i];
            int tabs = 0;
            while (tabs < l.length() && (l.charAt(tabs) == '\t' || l.charAt(tabs) == ' ')) {
                tabs++;
            }
            if (l.substring(0, tabs).indexOf('\t') >= 0) {
                l = l.substring(0, tabs).replace("\t", "  ") + l.substring(tabs);
                fixes.add("line " + (i + 1) + ": tab indent replaced with spaces (YAML does not allow tabs)");
            }
            if (!l.trim().startsWith("#")) {
                Matcher m = RISKY.matcher(l);
                if (m.matches()) {
                    String value = m.group(2);
                    int c = ConfigText.commentAt(value);
                    String comment = c < 0 ? "" : " " + value.substring(c);
                    String body = (c < 0 ? value : value.substring(0, c)).stripTrailing();
                    l = m.group(1) + "\"" + body.replace("\\", "\\\\").replace("\"", "\\\"") + "\"" + comment;
                    fixes.add("line " + (i + 1) + ": quoted " + body + " (YAML reads a leading " + body.charAt(0)
                            + " as a special character)");
                }
            }
            lines[i] = l;
        }
        return String.join("\n", lines);
    }

    // ---- helpers

    private static String load(YamlConfiguration c, String text) {
        try {
            c.loadFromString(text);
            return null;
        } catch (InvalidConfigurationException | RuntimeException e) {
            String m = e.getMessage() == null ? e.toString() : e.getMessage();
            return m.replaceAll("\\s+", " ").trim();
        }
    }

    private static boolean underFreeForm(String path) {
        for (String f : FREE_FORM) {
            if (path.startsWith(f + ".")) {
                return true;
            }
        }
        return false;
    }

    private static int templateIndent(String template, String path) {
        List<String> b = ConfigText.block(Arrays.asList(template.split("\n", -1)), path);
        return b == null || b.isEmpty() ? 0 : ConfigText.leading(b.get(0));
    }

    // punishments.at-violations: {3: [cmd]} -> a groups block holding one group "all" for every check
    private static List<String> oldPunishments(ConfigurationSection at, int indent) {
        String p = " ".repeat(indent);
        List<String> out = new ArrayList<>();
        out.add(p + "groups:");
        out.add(p + "  # moved from the old punishments.at-violations: counts the violations of every check together");
        out.add(p + "  all:");
        out.add(p + "    checks: [\"*\"]");
        out.add(p + "    at-violations:");
        for (String k : at.getKeys(false)) {
            out.add(p + "      " + k + ":");
            List<?> cmds = at.isList(k) ? at.getList(k) : List.of(String.valueOf(at.get(k)));
            for (Object cmd : cmds) {
                out.add(p + "        - " + ConfigText.scalar(String.valueOf(cmd)));
            }
        }
        return out;
    }

    private static Map<String, Object> flat(ConfigurationSection s) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (String k : s.getKeys(true)) {
            if (!s.isConfigurationSection(k)) {
                out.put(k, s.get(k));
            }
        }
        return out;
    }

    private static boolean same(Object a, Object b) {
        if (a instanceof Number x && b instanceof Number y) {
            return x.doubleValue() == y.doubleValue();
        }
        if (a instanceof List<?> x && b instanceof List<?> y) {
            if (x.size() != y.size()) {
                return false;
            }
            for (int i = 0; i < x.size(); i++) {
                if (!String.valueOf(x.get(i)).equals(String.valueOf(y.get(i)))) {
                    return false;
                }
            }
            return true;
        }
        return Objects.equals(a, b) || String.valueOf(a).equals(String.valueOf(b));
    }

    private static Double parse(String s) {
        try {
            return Double.parseDouble(s.trim().replace("_", ""));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String plain(double d) {
        return d == Math.rint(d) && Math.abs(d) < 1e15 ? Long.toString((long) d) : Double.toString(d);
    }

    // " (did you mean scan.judge-z?)" for a near miss of a real setting in the same section
    private static String suggestion(String path, YamlConfiguration defaults) {
        String best = null;
        int bestD = 3;
        for (String k : defaults.getKeys(true)) {
            if (defaults.isConfigurationSection(k)) {
                continue;
            }
            int d = distance(path, k);
            if (d < bestD) {
                bestD = d;
                best = k;
            }
        }
        return best == null ? "" : " (did you mean " + best + "?)";
    }

    private static int distance(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int[] cur = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) {
            prev[j] = j;
        }
        for (int i = 1; i <= a.length(); i++) {
            cur[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                cur[j] = Math.min(Math.min(cur[j - 1] + 1, prev[j] + 1),
                        prev[j - 1] + (a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1));
            }
            int[] t = prev;
            prev = cur;
            cur = t;
        }
        return prev[b.length()];
    }
}
