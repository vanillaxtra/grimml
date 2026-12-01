package dev.grimml.detect.packets;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;

/**
 * Finds the PacketEvents the running Grim uses and loads GrimML's packet code (package dev.grimml.detect.pe) against it.
 *
 * Grim bundles PacketEvents under its own package, and that package has moved between builds:
 * <ul>
 *   <li>ac.grim.grimac.shaded.packetevents: Grim and LightningGrim from 2.3.75 (Nov 2026)</li>
 *   <li>ac.grim.grimac.shaded.com.github.retrooper.packetevents: Grim 2.3.74 and older</li>
 *   <li>com.github.retrooper.packetevents: builds that use the separate packetevents plugin (shadePE=false)</li>
 * </ul>
 * A jar relocated at build time works with one of them only. So the pe classes are compiled against the plain
 * package and this loader rewrites their references to whichever one is there, the same rename the shade plugin does,
 * but at startup. Every other class still comes from the plugin's own class loader.
 */
public final class PacketLoader extends ClassLoader {

    static final String PE_PACKAGE = "dev.grimml.detect.pe.";
    static final String ENTRY = PE_PACKAGE + "PeHooks";
    static final String PLAIN = "com/github/retrooper/packetevents/";

    // checked in this order: Grim's own bundled copies first, so we always hook the instance Grim uses
    static final List<String> PREFIXES = List.of(
            "ac/grim/grimac/shaded/packetevents/",
            "ac/grim/grimac/shaded/com/github/retrooper/packetevents/",
            PLAIN);

    private final String target;

    PacketLoader(ClassLoader plugin, String target) {
        super("GrimML-packets", plugin);
        this.target = target;
    }

    public record Loaded(PacketBridge bridge, String packetEventsPackage) {
    }

    // finds PacketEvents and starts the bridge; throws with a readable message when there is none
    public static Loaded load(ClassLoader plugin) throws ReflectiveOperationException {
        String found = find(plugin);
        if (found == null) {
            throw new ClassNotFoundException("PacketEvents was not found inside GrimAC (looked in "
                    + String.join(", ", PREFIXES.stream().map(PacketLoader::dotted).toList()) + ")");
        }
        var loader = new PacketLoader(plugin, found);
        Object hooks = loader.loadClass(ENTRY).getConstructor().newInstance();
        return new Loaded((PacketBridge) hooks, dotted(found));
    }

    static String find(ClassLoader plugin) {
        for (String prefix : PREFIXES) {
            try {
                Class.forName(dotted(prefix) + ".PacketEvents", false, plugin);
                return prefix;
            } catch (ClassNotFoundException | LinkageError ignored) {
                // not this one
            }
        }
        return null;
    }

    private static String dotted(String prefix) {
        return prefix.substring(0, prefix.length() - 1).replace('/', '.');
    }

    @Override
    protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
        if (!name.startsWith(PE_PACKAGE)) {
            return super.loadClass(name, resolve); // parent first: the plugin, Grim, Paper
        }
        synchronized (getClassLoadingLock(name)) {
            Class<?> c = findLoadedClass(name);
            if (c == null) {
                byte[] bytes;
                try (InputStream in = getParent().getResourceAsStream(name.replace('.', '/') + ".class")) {
                    if (in == null) {
                        throw new ClassNotFoundException(name);
                    }
                    bytes = remap(in.readAllBytes(), PLAIN, target);
                } catch (IOException e) {
                    throw new ClassNotFoundException(name, e);
                }
                c = defineClass(name, bytes, 0, bytes.length, PacketLoader.class.getProtectionDomain());
            }
            if (resolve) {
                resolveClass(c);
            }
            return c;
        }
    }

    /**
     * Rewrites every constant-pool string that names the from package (class names, descriptors, signatures) to the
     * to package. Only CONSTANT_Utf8 entries change and nothing in a class file points at byte offsets inside the
     * constant pool, so the rest of the file is copied as it is.
     */
    static byte[] remap(byte[] cls, String from, String to) throws IOException {
        if (from.equals(to)) {
            return cls;
        }
        var in = new DataInputStream(new ByteArrayInputStream(cls));
        var buf = new ByteArrayOutputStream(cls.length + 512);
        var out = new DataOutputStream(buf);
        out.writeInt(in.readInt());     // magic
        out.writeShort(in.readUnsignedShort()); // minor
        out.writeShort(in.readUnsignedShort()); // major
        int count = in.readUnsignedShort();
        out.writeShort(count);
        for (int i = 1; i < count; i++) {
            int tag = in.readUnsignedByte();
            out.writeByte(tag);
            switch (tag) {
                case 1 -> out.writeUTF(in.readUTF().replace(from, to));                 // Utf8
                case 7, 8, 16, 19, 20 -> out.writeShort(in.readUnsignedShort());        // Class, String, MethodType, Module, Package
                case 15 -> {                                                            // MethodHandle
                    out.writeByte(in.readUnsignedByte());
                    out.writeShort(in.readUnsignedShort());
                }
                case 3, 4, 9, 10, 11, 12, 17, 18 -> out.writeInt(in.readInt());         // Integer, Float, refs, NameAndType, (Invoke)Dynamic
                case 5, 6 -> {                                                          // Long, Double take two slots
                    out.writeLong(in.readLong());
                    i++;
                }
                default -> throw new IOException("unknown constant pool tag " + tag + " at entry " + i);
            }
        }
        in.transferTo(out);
        out.flush();
        return buf.toByteArray();
    }
}
