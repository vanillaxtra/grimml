package dev.grimml.detect.overlay;

import java.util.UUID;

/**
 * The staff overlay as the rest of the plugin sees it. The real one (dev.grimml.detect.pe.Overlay) is built on
 * PacketEvents and loaded through PacketLoader, so nothing outside the pe package may name it.
 */
public interface OverlayView {

    void settings(OverlaySettings s);

    void alert(UUID target, String check, double confidence, int flagged, int windows);

    void live(UUID target, String check, int windows, int flagged, double mean);

    void refresh();

    void forgetTarget(UUID target);

    boolean toggle(UUID viewer);

    boolean isOn(UUID viewer);

    void turnOff(UUID viewer);

    void viewerQuit(UUID viewer);

    void shutdown();
}
