package dev.grimml.detect.packets;

import dev.grimml.detect.overlay.OverlaySettings;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * PacketLoader finds Grim's PacketEvents and loads the pe package against it.
 * The "fake Grim" below serves PacketEvents under ac.grim.grimac.shaded.packetevents (the package Grim and
 * LightningGrim 2.3.75+ use), so this runs the same load a LightningGrim server does.
 */
public final class PacketLoaderSelfCheck {

    private static final String NEW = PacketLoader.PREFIXES.get(0);
    private static final String[] PE_CLASSES = {"PeHooks", "Overlay", "Overlay$Holo", "Overlay$Viewer", "PacketTap",
            "ClickedBlock"};

    public static void main(String[] args) throws Exception {
        ClassLoader test = PacketLoaderSelfCheck.class.getClassLoader();

        // the remap itself: every pe class parses, no plain reference is left, a no-op rename changes nothing
        for (String n : PE_CLASSES) {
            byte[] in = bytes(test, "dev/grimml/detect/pe/" + n + ".class");
            byte[] out = PacketLoader.remap(in, PacketLoader.PLAIN, NEW);
            String text = new String(out, StandardCharsets.ISO_8859_1);
            check(!text.contains(PacketLoader.PLAIN), n + ": plain PacketEvents reference left");
            check(text.contains(NEW) || n.equals("Overlay$Holo"), n + ": no reference renamed"); // Holo uses none
            check(java.util.Arrays.equals(PacketLoader.remap(in, "zz/none/", "zz/other/"), in),
                    n + ": rewriting the constant pool changed bytes it should not");
        }

        // plain PacketEvents on the classpath (Grim built without it inside, separate packetevents plugin)
        check(PacketLoader.PLAIN.equals(PacketLoader.find(test)), "plain PacketEvents found");
        var plain = PacketLoader.load(test);
        check(plain.packetEventsPackage().equals("com.github.retrooper.packetevents"), "plain package named");

        // LightningGrim / Grim 2.3.75+: PacketEvents only under ac.grim.grimac.shaded.packetevents
        ClassLoader grim = new FakeGrim(test);
        check(NEW.equals(PacketLoader.find(grim)), "Grim's new package found first: " + PacketLoader.find(grim));
        var loaded = PacketLoader.load(grim);
        check(loaded.packetEventsPackage().equals("ac.grim.grimac.shaded.packetevents"), "new package named");
        Class<?> hooks = loaded.bridge().getClass();
        check(hooks.getClassLoader() instanceof PacketLoader, "pe loaded by PacketLoader");
        String tapType = hooks.getDeclaredField("tap").getType().getName();
        check(tapType.equals("ac.grim.grimac.shaded.packetevents.event.PacketListenerCommon"), "linked to " + tapType);
        var view = loaded.bridge().overlay(new OverlaySettings(true, 0.5f, 0.8f, 4, 60_000L, true, false, 0, "", "", ""),
                id -> null, id -> null, c -> c, () -> 1);
        check(view.getClass().getSuperclass().getName()
                .equals("ac.grim.grimac.shaded.packetevents.event.PacketListenerAbstract"), "overlay extends Grim's listener");
        check(!view.isOn(java.util.UUID.randomUUID()), "overlay works through the interface");
        System.out.println("packet loader: all checks passed");
    }

    // serves PacketEvents classes only under Grim's new shaded package, like the GrimAC plugin's class loader
    private static final class FakeGrim extends ClassLoader {
        private static final String SHADED = NEW.replace('/', '.');

        FakeGrim(ClassLoader parent) {
            super("fake-grim", parent);
        }

        @Override
        protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
            if (name.startsWith("com.github.retrooper.packetevents.")) {
                throw new ClassNotFoundException(name); // hidden: only the shaded copy exists
            }
            if (!name.startsWith(SHADED)) {
                return super.loadClass(name, resolve);
            }
            synchronized (getClassLoadingLock(name)) {
                Class<?> c = findLoadedClass(name);
                if (c == null) {
                    String plainPath = PacketLoader.PLAIN + name.substring(SHADED.length()).replace('.', '/') + ".class";
                    try {
                        byte[] b = PacketLoader.remap(bytes(getParent(), plainPath), PacketLoader.PLAIN, NEW);
                        c = defineClass(name, b, 0, b.length);
                    } catch (IOException e) {
                        throw new ClassNotFoundException(name, e);
                    }
                }
                return c;
            }
        }
    }

    private static byte[] bytes(ClassLoader cl, String path) throws IOException {
        try (InputStream in = cl.getResourceAsStream(path)) {
            if (in == null) {
                throw new IOException("missing " + path);
            }
            return in.readAllBytes();
        }
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }
}
