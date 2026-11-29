package dev.grimml.hooks;

import dev.grimml.GrimMLPlugin;
import dev.grimml.roster.BanLabelService;
import litebans.api.Entry;
import litebans.api.Events;
import org.bukkit.Bukkit;

import java.util.UUID;

// litebans entryAdded is async file append only
public final class LiteBansHook {

    private final GrimMLPlugin plugin;
    private final BanLabelService labels;
    private Events.Listener listener;

    public LiteBansHook(GrimMLPlugin plugin, BanLabelService labels) {
        this.plugin = plugin;
        this.labels = labels;
    }

    public void enable() {
        if (!Bukkit.getPluginManager().isPluginEnabled("LiteBans")) {
            return;
        }
        try {
            listener = new Events.Listener() {
                @Override
                public void entryAdded(Entry entry) {
                    if (entry == null || !"ban".equalsIgnoreCase(entry.getType())) {
                        return;
                    }
                    UUID uuid = BanLabelService.parseUuid(entry.getUuid());
                    if (uuid == null) {
                        return;
                    }
                    labels.onCombatBan(uuid, entry.getReason(), "litebans");
                }
            };
            Events.get().register(listener);
            plugin.getLogger().info("litebans ban labels enabled");
        } catch (NoClassDefFoundError | IllegalStateException e) {
            listener = null;
            plugin.getLogger().info("litebans api missing; combat ban labels skipped");
        }
    }

    public void disable() {
        Events.Listener registered = listener;
        listener = null;
        if (registered == null) {
            return;
        }
        try {
            Events.get().unregister(registered);
        } catch (NoClassDefFoundError | IllegalStateException e) {
            plugin.getLogger().fine("litebans listener already gone: " + e.getMessage());
        }
    }
}
