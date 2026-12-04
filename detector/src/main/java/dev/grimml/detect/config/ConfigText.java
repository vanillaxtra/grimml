package dev.grimml.detect.config;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Writes user values into the commented template text, so the template's comments, order and new keys survive and
 * the user's values win. Key paths are tracked by indent. Free-form sections (whose keys the user names, such as
 * punishments.groups) are copied as the user's own lines, comments included.
 * After the PluginBrain ConfigTextMerger (CelestCombat Xtra).
 */
final class ConfigText {
    static final Pattern KEY_LINE = Pattern.compile("^(\\s*)([^:#\\s-][^:]*?)\\s*:(\\s.*|)$");

    private ConfigText() {
    }

    /**
     * @param template template lines
     * @param values   user values by full path (leaves only: scalars and lists)
     * @param raw      free-form path -> the user's lines for that key and its block, already at the template's indent
     */
    static List<String> merge(List<String> template, Map<String, Object> values, Map<String, List<String>> raw) {
        List<String> out = new ArrayList<>(template.size() + 16);
        Deque<Frame> stack = new ArrayDeque<>();
        int i = 0;
        while (i < template.size()) {
            String line = template.get(i);
            String trimmed = line.trim();
            Matcher m = KEY_LINE.matcher(line);
            if (trimmed.isEmpty() || trimmed.startsWith("#") || !m.matches()) {
                out.add(line);
                i++;
                continue;
            }
            int indent = m.group(1).length();
            String key = m.group(2).trim();
            while (!stack.isEmpty() && stack.peek().indent >= indent) {
                stack.pop();
            }
            String path = stack.isEmpty() ? key : stack.peek().path + "." + key;
            stack.push(new Frame(indent, path));

            List<String> own = raw.get(path);
            if (own != null) {
                out.addAll(own);
                i = skipBlock(template, i, indent);
                continue;
            }
            if (!values.containsKey(path)) {
                out.add(line);
                i++;
                continue;
            }
            Object value = values.get(path);
            String pad = m.group(1);
            if (value instanceof Collection<?> list) {
                if (list.isEmpty()) {
                    out.add(pad + key + ": []" + inlineComment(m.group(3)));
                } else {
                    out.add(pad + key + ":");
                    for (Object item : list) {
                        out.add(pad + "  - " + scalar(item));
                    }
                }
                i = skipBlock(template, i, indent);
                continue;
            }
            String head = pad + key + ": " + scalar(value);
            String comment = inlineComment(m.group(3));
            int col = commentColumn(line);
            out.add(comment.isEmpty() ? head
                    : head + " ".repeat(Math.max(1, col - head.length())) + comment.substring(1));
            i = keyHasBlock(template, i, indent) ? skipBlock(template, i, indent) : i + 1;
        }
        return out;
    }

    /** The key line at path and its whole block in lines, or null. Trailing comments before the next key stay out. */
    static List<String> block(List<String> lines, String path) {
        Deque<Frame> stack = new ArrayDeque<>();
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            Matcher m = KEY_LINE.matcher(line);
            if (line.trim().startsWith("#") || !m.matches()) {
                continue;
            }
            int indent = m.group(1).length();
            String key = m.group(2).trim();
            while (!stack.isEmpty() && stack.peek().indent >= indent) {
                stack.pop();
            }
            String p = stack.isEmpty() ? key : stack.peek().path + "." + key;
            stack.push(new Frame(indent, p));
            if (p.equals(path)) {
                return new ArrayList<>(lines.subList(i, skipBlock(lines, i, indent)));
            }
        }
        return null;
    }

    /** Moves lines so their first line starts at indent spaces. */
    static List<String> reindent(List<String> lines, int indent) {
        if (lines.isEmpty()) {
            return lines;
        }
        int delta = indent - leading(lines.get(0));
        List<String> out = new ArrayList<>(lines.size());
        for (String l : lines) {
            if (l.isBlank() || delta == 0) {
                out.add(l.isBlank() ? "" : l);
            } else if (delta > 0) {
                out.add(" ".repeat(delta) + l);
            } else {
                out.add(l.substring(Math.min(-delta, leading(l))));
            }
        }
        return out;
    }

    // true if the key line has no inline value and its block follows
    private static boolean keyHasBlock(List<String> lines, int keyLine, int indent) {
        Matcher m = KEY_LINE.matcher(lines.get(keyLine));
        String rest = m.matches() ? stripComment(m.group(3)).trim() : "";
        return rest.isEmpty() || rest.equals("|") || rest.equals(">") || rest.startsWith("|") || rest.startsWith(">");
    }

    /** Index just past the key line's block (nested keys, list items, block scalar). */
    static int skipBlock(List<String> lines, int keyLine, int keyIndent) {
        int i = keyLine + 1;
        while (i < lines.size()) {
            String line = lines.get(i);
            String t = line.trim();
            if (t.isEmpty() || t.startsWith("#")) {
                if (!t.isEmpty() && leading(line) > keyIndent) {
                    i++; // indented under the key (e.g. a commented-out group): part of the block
                    continue;
                }
                int j = i + 1;
                while (j < lines.size() && (lines.get(j).trim().isEmpty() || lines.get(j).trim().startsWith("#"))) {
                    j++;
                }
                if (j >= lines.size() || leading(lines.get(j)) <= keyIndent) {
                    // comments above the next key belong to it; deeper comments before it are still this block's
                    int end = i;
                    for (int k = i; k < j; k++) {
                        String c = lines.get(k);
                        if (!c.trim().isEmpty() && leading(c) > keyIndent) {
                            end = k + 1;
                        }
                    }
                    return end;
                }
                i++;
                continue;
            }
            boolean listItem = t.startsWith("- ") || t.equals("-");
            if (leading(line) < keyIndent || (leading(line) == keyIndent && !listItem)) {
                return i;
            }
            i++;
        }
        return i;
    }

    static String inlineComment(String rest) {
        if (rest == null) {
            return "";
        }
        String s = rest.trim();
        int at = commentAt(s);
        return at < 0 ? "" : " " + s.substring(at);
    }

    // column where the line's inline comment starts, so a patched value keeps the comments lined up
    private static int commentColumn(String line) {
        int colon = line.indexOf(':');
        int at = colon < 0 ? -1 : commentAt(line.substring(colon + 1));
        return at < 0 ? 0 : colon + 1 + at;
    }

    static String stripComment(String rest) {
        if (rest == null) {
            return "";
        }
        int at = commentAt(rest);
        return at < 0 ? rest : rest.substring(0, at);
    }

    // index of a # that starts a comment (outside quotes, at the start or after a space), or -1
    static int commentAt(String s) {
        boolean single = false;
        boolean dbl = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\'' && !dbl) {
                single = !single;
            } else if (c == '"' && !single && (i == 0 || s.charAt(i - 1) != '\\')) {
                dbl = !dbl;
            } else if (c == '#' && !single && !dbl && (i == 0 || Character.isWhitespace(s.charAt(i - 1)))) {
                return i;
            }
        }
        return -1;
    }

    static String scalar(Object v) {
        if (v == null) {
            return "\"\"";
        }
        if (v instanceof Boolean || v instanceof Integer || v instanceof Long) {
            return v.toString();
        }
        if (v instanceof Number n) {
            double d = n.doubleValue();
            return d == Math.rint(d) && Math.abs(d) < 1e15 ? String.format(java.util.Locale.ROOT, "%.1f", d)
                    : Double.toString(d);
        }
        String s = String.valueOf(v);
        return needsQuotes(s) ? "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n") + "\"" : s;
    }

    private static boolean needsQuotes(String s) {
        if (s.isEmpty()) {
            return true;
        }
        String lower = s.toLowerCase(java.util.Locale.ROOT);
        if (List.of("true", "false", "null", "yes", "no", "on", "off", "~").contains(lower)) {
            return true;
        }
        try {
            Double.parseDouble(s);
            return true;
        } catch (NumberFormatException ignored) {
            // not a number
        }
        for (char c : s.toCharArray()) {
            if (":#{}[],&*!|>'\"%@`\\".indexOf(c) >= 0 || Character.isWhitespace(c) || c > 126) {
                return true;
            }
        }
        return false;
    }

    static int leading(String line) {
        int n = 0;
        while (n < line.length() && line.charAt(n) == ' ') {
            n++;
        }
        return n;
    }

    private record Frame(int indent, String path) {
    }
}
