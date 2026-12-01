package dev.grimml.detect.overlay;

// the overlay section of config.yml (MiniMessage line formats)
public record OverlaySettings(boolean enabled, float height, float scale, int maxLines, long keepMs, boolean showWatching,
                              boolean seeThrough, int background, String flagged, String watching, String rule) {
    public static final long LIVE_KEEP_MS = 30_000L;
}
