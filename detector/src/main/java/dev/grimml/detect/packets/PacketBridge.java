package dev.grimml.detect.packets;

import dev.grimml.detect.overlay.OverlaySettings;
import dev.grimml.detect.overlay.OverlayView;
import dev.grimml.detect.track.PlayerTrack;

import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.IntSupplier;

// everything the plugin needs from PacketEvents; made by PacketLoader.load (dev.grimml.detect.pe.PeHooks)
public interface PacketBridge {

    // makes the staff overlay (call before listen so its packet listener is registered too)
    OverlayView overlay(OverlaySettings settings, Function<UUID, Integer> entityIdOf, Function<UUID, double[]> position,
                        Function<String, String> friendly, IntSupplier nextEntityId);

    // starts feeding tracks from packets
    void listen(Map<UUID, PlayerTrack> tracks, IntSupplier tick);

    // takes every listener out of PacketEvents
    void stop();
}
