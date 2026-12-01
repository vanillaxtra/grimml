package dev.grimml.detect.overlay;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;
import net.kyori.adventure.text.serializer.gson.GsonComponentSerializer;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

// the hologram text: MiniMessage lines -> one JSON component (no PacketEvents here, so it is tested on its own)
public final class OverlayText {

    private static final MiniMessage MM = MiniMessage.miniMessage();

    private OverlayText() {
    }

    // returns null when there is nothing to show
    public static String render(List<OverlayLines.Line> ls, OverlaySettings s, Function<String, String> friendly) {
        if (ls.isEmpty()) {
            return null;
        }
        List<Component> parts = new ArrayList<>();
        for (OverlayLines.Line l : ls) {
            String fmt = switch (l.kind()) {
                case FLAGGED -> s.flagged();
                case WATCHING -> s.watching();
                case RULE -> s.rule();
            };
            TagResolver tags = TagResolver.resolver(
                    Placeholder.unparsed("check", friendly.apply(l.check())),
                    Placeholder.unparsed("confidence", String.valueOf(Math.round(l.confidence() * 100))),
                    Placeholder.unparsed("flagged", String.valueOf(Math.max(0, l.flagged()))),
                    Placeholder.unparsed("windows", String.valueOf(Math.max(0, l.windows()))),
                    Placeholder.unparsed("count", String.valueOf(l.count())));
            parts.add(MM.deserialize(fmt, tags));
        }
        return GsonComponentSerializer.gson().serialize(Component.join(JoinConfiguration.newlines(), parts));
    }
}
