package dev.grimml.detect.config;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.logging.Logger;

/** Runs {@link ConfigUpdate} on plugins/GrimML/config.yml: backup, write, log. Call before the config is read. */
public final class ConfigFile {

    private ConfigFile() {
    }

    /** @return a one-line summary for whoever ran /grimml reload, or null if nothing changed */
    public static String update(Path dataFolder, InputStream bundled, int version, Logger log) {
        Path file = dataFolder.resolve("config.yml");
        if (bundled == null || !Files.exists(file)) {
            return null; // saveDefaultConfig writes a fresh one
        }
        ConfigUpdate.Result r;
        try (bundled) {
            String template = new String(bundled.readAllBytes(), StandardCharsets.UTF_8);
            r = ConfigUpdate.run(Files.readString(file, StandardCharsets.UTF_8), template, version);
        } catch (IOException | RuntimeException e) {
            log.warning("Could not check config.yml for updates (" + e + "); it was left as it is.");
            return null;
        }
        r.notes().forEach(log::warning);
        if (r.unreadable() != null) {
            log.severe("config.yml cannot be read: " + r.unreadable());
            log.severe("GrimML runs on its default settings until config.yml is fixed (then /grimml reload). "
                    + "The file was not changed.");
            return "config.yml cannot be read, defaults in use: see the console";
        }
        if (r.updated() == null) {
            return null;
        }
        String stamp = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"));
        Path backup = dataFolder.resolve(r.upgraded()
                ? "config_backup_v" + r.fromVersion() + ".yml"
                : "config_backup_v" + r.fromVersion() + "_" + stamp + ".yml");
        if (Files.exists(backup)) {
            backup = dataFolder.resolve("config_backup_v" + r.fromVersion() + "_" + stamp + ".yml");
        }
        try {
            Files.copy(file, backup, StandardCopyOption.REPLACE_EXISTING);
            Path tmp = dataFolder.resolve("config.yml.tmp");
            Files.writeString(tmp, r.updated(), StandardCharsets.UTF_8);
            try {
                Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (java.nio.file.AtomicMoveNotSupportedException e) {
                Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException e) {
            log.warning("Could not write the updated config.yml (" + e + "); it was left as it is.");
            return null;
        }
        if (r.upgraded()) {
            log.info("config.yml updated from version " + r.fromVersion() + " to " + r.toVersion()
                    + ": new settings added with their defaults and comments, your values kept.");
        } else {
            log.info("config.yml had problems GrimML could fix:");
        }
        r.fixes().forEach(f -> log.info("  - " + f));
        log.info("Your previous config.yml is saved as " + backup.getFileName() + ".");
        return r.upgraded()
                ? "config.yml updated to version " + r.toVersion() + (r.fixes().isEmpty() ? "" : ", " + r.fixes().size()
                + " fixes") + ": see the console"
                : "config.yml: " + r.fixes().size() + " problems fixed, see the console";
    }
}
