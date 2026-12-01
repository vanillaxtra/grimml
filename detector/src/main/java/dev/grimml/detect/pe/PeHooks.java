package dev.grimml.detect.pe;

import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerCommon;
import dev.grimml.detect.overlay.OverlaySettings;
import dev.grimml.detect.overlay.OverlayView;
import dev.grimml.detect.packets.PacketBridge;
import dev.grimml.detect.track.PlayerTrack;

import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.IntSupplier;

/**
 * The only way into the pe package. PacketLoader loads this class (and everything it uses here) with the PacketEvents
 * references pointed at the copy the running Grim uses, then the plugin talks to it through PacketBridge.
 */
public final class PeHooks implements PacketBridge {

    private Overlay overlay;
    private PacketListenerCommon tap;

    public PeHooks() {
        PacketEvents.getAPI(); // fail here, at load, if this PacketEvents copy is not set up
    }

    @Override
    public OverlayView overlay(OverlaySettings settings, Function<UUID, Integer> entityIdOf,
                               Function<UUID, double[]> position, Function<String, String> friendly,
                               IntSupplier nextEntityId) {
        overlay = new Overlay(settings, entityIdOf, position, friendly, nextEntityId);
        return overlay;
    }

    @Override
    public void listen(Map<UUID, PlayerTrack> tracks, IntSupplier tick) {
        var events = PacketEvents.getAPI().getEventManager();
        tap = events.registerListener(new PacketTap(tracks, tick));
        if (overlay != null) {
            events.registerListener(overlay);
        }
    }

    @Override
    public void stop() {
        var events = PacketEvents.getAPI().getEventManager();
        if (tap != null) {
            events.unregisterListener(tap);
            tap = null;
        }
        if (overlay != null) {
            events.unregisterListener(overlay);
        }
    }
}
