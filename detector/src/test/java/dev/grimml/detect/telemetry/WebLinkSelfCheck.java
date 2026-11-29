package dev.grimml.detect.telemetry;

import com.sun.net.httpserver.HttpServer;

import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.logging.Logger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * /grimml web links: signed with the server's web key, names only in the #fragment (their hash in the token), the
 * key registered once with the receiver, and a 409 reported instead of retried forever.
 *
 * With arguments {@code <telemetry dir> <receiver upload url> <player uuid> <name>} it prints one player link
 * instead (the receiver's web test uses that to check Java-made links against the real receiver).
 */
public final class WebLinkSelfCheck {

    public static void main(String[] args) throws Exception {
        Logger log = Logger.getLogger("test");
        Telemetry.Sampling S = new Telemetry.Sampling(0.25, 1.0, 1.0, 6, 0, 10_000L);
        if (args.length == 4) {
            Telemetry t = new Telemetry(Path.of(args[0]), new Telemetry.Settings(false, args[1], 60, S), log, "1.2.0",
                    "1.21.11", () -> 10, new String[0]);
            System.out.println(t.webLink(UUID.fromString(args[2]), args[3], null, Map.of(), System.currentTimeMillis()));
            t.shutdown();
            return;
        }

        List<String> bodies = new CopyOnWriteArrayList<>();
        int[] reply = {201};
        HttpServer srv = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        srv.createContext("/grimml/v1/web/register", ex -> {
            bodies.add(ex.getRequestHeaders().getFirst("X-GrimML-Server") + " " + new String(ex.getRequestBody().readAllBytes(),
                    StandardCharsets.UTF_8));
            ex.sendResponseHeaders(reply[0], -1);
            ex.close();
        });
        srv.start();
        String url = "http://127.0.0.1:" + srv.getAddress().getPort() + "/grimml/v1/upload";
        Path dir = Files.createTempDirectory("grimml-web");
        Telemetry t = new Telemetry(dir, new Telemetry.Settings(false, url, 60, S), log, "1.2.0", "1.21.11", () -> 10,
                new String[0]);
        check(Telemetry.base(url).endsWith("/grimml/v1"), "base url " + Telemetry.base(url));
        String key = Files.readString(dir.resolve("web-key")).trim();
        check(key.matches("[0-9a-f]{64}"), "web key made");

        // a player link: token in the fragment, name url-encoded after it, only the name's hash inside the token
        UUID steve = UUID.randomUUID();
        UUID mod = UUID.randomUUID();
        long now = 1_795_600_000_000L;
        String link = t.webLink(steve, "Steve_99", mod, Map.of(), now);
        check(link.startsWith(Telemetry.base(url) + "/web/#t="), "link shape " + link);
        String frag = link.substring(link.indexOf('#') + 1);
        Map<String, String> f = params(frag);
        check("Steve_99".equals(f.get("n")), "name in fragment");
        String token = f.get("t");
        String[] parts = token.split("\\.");
        check(parts.length == 2, "token has two parts");
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(java.util.HexFormat.of().parseHex(key), "HmacSHA256"));
        String sig = Base64.getUrlEncoder().withoutPadding().encodeToString(mac.doFinal(parts[0].getBytes(StandardCharsets.US_ASCII)));
        check(sig.equals(parts[1]), "signed with the web key");
        String claims = new String(Base64.getUrlDecoder().decode(parts[0]), StandardCharsets.UTF_8);
        check(claims.contains("\"r\":\"player\"") && claims.contains("\"p\":\"" + t.player(steve) + "\"")
                && claims.contains("\"nh\":\"" + Telemetry.sha16("steve_99") + "\"")
                && claims.contains("\"by\":\"" + t.player(mod) + "\"")
                && claims.contains("\"iat\":1795600000,\"exp\":1795600600"), "claims " + claims);
        check(!claims.contains("Steve") && !claims.contains(steve.toString()), "no name or uuid in the token");
        check(!t.webLink(steve, "Steve_99", mod, Map.of(), now).equals(link), "a new nonce every time");

        // a server link: names list in the fragment, its hash in the token; odd names left out
        Map<UUID, String> known = new LinkedHashMap<>();
        known.put(steve, "Steve_99");
        known.put(mod, "bad name<");
        String all = t.webLink(null, null, null, known, now);
        Map<String, String> g = params(all.substring(all.indexOf('#') + 1));
        check((t.player(steve) + ":Steve_99").equals(g.get("m")), "names list " + g.get("m"));
        String c2 = new String(Base64.getUrlDecoder().decode(g.get("t").split("\\.")[0]), StandardCharsets.UTF_8);
        check(c2.contains("\"r\":\"server\"") && c2.contains("\"nm\":\"" + Telemetry.sha16(g.get("m")) + "\"")
                && !c2.contains("\"p\":") && !c2.contains("\"by\":"), "server claims " + c2);

        // registering: sends the id and key once, then stops; a 409 is shown, not ready
        t.registerWeb();
        check(bodies.isEmpty(), "telemetry off: no register");
        t.settings(new Telemetry.Settings(true, url, 60, S));
        t.registerWeb();
        Thread.sleep(300); // the settings() call also queues one on the telemetry thread
        check(t.webReady() && bodies.size() >= 1, "registered: " + bodies);
        check(bodies.get(0).equals(t.serverId() + " {\"key\":\"" + key + "\"}"), "register body " + bodies.get(0));
        int n = bodies.size();
        t.registerWeb();
        check(bodies.size() == n, "not sent again once ready");

        Telemetry t2 = new Telemetry(Files.createTempDirectory("grimml-web2"), new Telemetry.Settings(false, url, 60, S),
                log, "1.2.0", "1.21.11", () -> 10, new String[0]);
        reply[0] = 409;
        t2.settings(new Telemetry.Settings(true, url, 60, S));
        t2.registerWeb();
        check(!t2.webReady() && t2.webState().contains("different web key"), "409: " + t2.webState());

        t.shutdown();
        t2.shutdown();
        srv.stop(0);
        System.out.println("WebLinkSelfCheck OK");
    }

    private static Map<String, String> params(String q) {
        Map<String, String> out = new LinkedHashMap<>();
        for (String kv : q.split("&")) {
            int eq = kv.indexOf('=');
            out.put(kv.substring(0, eq), URLDecoder.decode(kv.substring(eq + 1), StandardCharsets.UTF_8));
        }
        return out;
    }

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError("WebLinkSelfCheck failed: " + what);
        }
    }
}
