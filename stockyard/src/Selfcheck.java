// Self-check: for every bug, run its trigger in clean mode (rule holds), with only that bug on (symptom shows) and with
// every OTHER bug on (rule still holds). Then crawl every page as every role with all bugs on (no 5xx).
// Uses a throwaway database. Run: ./run.sh --selfcheck
import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.util.*;
import java.util.function.Supplier;
import java.util.stream.Collectors;

final class Selfcheck {
    static String base;

    static final class Client {
        final HttpClient http = HttpClient.newBuilder().cookieHandler(new CookieManager()).followRedirects(HttpClient.Redirect.NEVER).build();

        Client(String user) {
            if (post("/login", "username", user, "password", Db.PASSWORD) != 303) throw new IllegalStateException("login failed for " + user);
        }

        int post(String path, String... kv) {
            StringJoiner body = new StringJoiner("&");
            for (int i = 0; i + 1 < kv.length; i += 2)
                body.add(URLEncoder.encode(kv[i], java.nio.charset.StandardCharsets.UTF_8) + "=" + URLEncoder.encode(kv[i + 1], java.nio.charset.StandardCharsets.UTF_8));
            return send(HttpRequest.newBuilder(URI.create(base + path)).header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString())).build()).statusCode();
        }

        HttpResponse<String> get(String path) { return send(HttpRequest.newBuilder(URI.create(base + path)).GET().build()); }

        HttpResponse<String> send(HttpRequest r) {
            try { return http.send(r, HttpResponse.BodyHandlers.ofString()); } catch (Exception e) { throw new RuntimeException(e); }
        }
    }

    static Client login(String u) { return new Client(u); }
    static long qty(int product, String bin) { return Db.num("SELECT COALESCE(SUM(s.qty),0) FROM stock s JOIN bins b ON b.id=s.bin_id WHERE s.product_id=? AND b.code=?", product, bin); }
    static String col(String sql, Object... a) { return Db.S(Db.one(sql, a).values().iterator().next()); }

    record Case(Supplier<List<Object>> fn, List<Object> clean, List<Object> bug) {}

    static final Map<String, Case> CASES = new LinkedHashMap<>();

    static void c(String id, Supplier<List<Object>> fn, List<Object> clean, List<Object> bug) { CASES.put(id, new Case(fn, clean, bug)); }

    static {
        c("RC01", () -> {
            int code = login("rex").post("/inbound/lines/1/receive", "qty", "45", "bin_id", "4");
            return List.of(code, Db.num("SELECT qty_received FROM inbound_lines WHERE id=1"), qty(1, "B-01"));
        }, List.of(422, 0L, 50L), List.of(303, 45L, 95L));
        c("RC02", () -> {
            login("rex").post("/inbound/lines/1/receive", "qty", "40", "bin_id", "4");
            return List.of(col("SELECT status FROM inbound WHERE id=1"));
        }, List.of("Partially received"), List.of("Received"));
        c("AL01", () -> List.of(login("sam").post("/orders/5/allocate"), col("SELECT status FROM orders WHERE id=5")),
            List.of(422, "New"), List.of(303, "Allocated"));
        c("AL02", () -> List.of(login("sam").post("/orders/6/allocate"), col("SELECT status FROM orders WHERE id=6")),
            List.of(422, "New"), List.of(303, "Allocated"));
        c("AL03", () -> {
            Client s = login("sam");
            s.post("/orders/3/cancel");
            return List.of(s.post("/orders/4/allocate"), col("SELECT status FROM orders WHERE id=4"));
        }, List.of(303, "Allocated"), List.of(422, "New"));
        c("PK01", () -> {
            int code = login("pia").post("/orders/lines/3/pick", "bin_id", "1", "qty", "35");
            return List.of(code, Db.num("SELECT qty_picked FROM order_lines WHERE id=3"), qty(4, "A-01"));
        }, List.of(422, 0L, 40L), List.of(303, 35L, 5L));
        c("PK02", () -> List.of(login("pia").post("/orders/2/ship"), col("SELECT status FROM orders WHERE id=2")),
            List.of(422, "Allocated"), List.of(303, "Shipped"));
        c("TR01", () -> List.of(login("rex").post("/transfers", "product_id", "1", "from_bin", "1", "to_bin", "2", "qty", "60"), qty(1, "A-01")),
            List.of(422, 30L), List.of(303, -30L));
        c("CC01", () -> {
            login("rex").post("/counts", "product_id", "3", "bin_id", "3", "counted", "0");
            return List.of(col("SELECT status FROM adjustments ORDER BY id DESC LIMIT 1"), qty(3, "A-03"));
        }, List.of("Pending", 10L), List.of("Applied", 0L));
        c("CC02", () -> List.of(login("rex").post("/adjustments/1/approve"), col("SELECT status FROM adjustments WHERE id=1"), qty(5, "B-02")),
            List.of(403, "Pending", 100L), List.of(303, "Approved", 95L));
        c("RT01", () -> List.of(login("sam").post("/orders/lines/2/return", "qty", "6", "reason", "Wrong size"), Db.num("SELECT COUNT(*) FROM returns")),
            List.of(422, 0L), List.of(303, 1L));
        c("RT02", () -> {
            login("sam").post("/orders/lines/1/return", "qty", "2", "reason", "Damaged box");
            return List.of(qty(1, "Q-01"), qty(1, "A-01"));
        }, List.of(2L, 30L), List.of(0L, 32L));
        c("RO01", () -> List.of(login("mona").get("/").body().contains("<td>WSH-300</td>")), List.of(true), List.of(false));
    }

    static List<Object> run(String bugs, Supplier<List<Object>> fn) {
        Bugs.set(bugs);
        Db.reset();
        Stockyard.sessions.clear();
        return fn.get();
    }

    static List<String> crawl() {
        Bugs.set("all");
        Db.reset();
        List<String> pages = new ArrayList<>(List.of("/", "/products", "/bins", "/inbound", "/orders", "/orders/new", "/transfers", "/counts",
            "/returns", "/notifications", "/audit", "/orders/999", "/inbound/999", "/nope", "/style.css"));
        for (int i = 1; i <= 8; i++) pages.add("/orders/" + i);
        for (int i = 1; i <= 3; i++) pages.add("/inbound/" + i);
        List<String> bad = new ArrayList<>();
        for (String u : List.of("ada", "mona", "rex", "pia", "sam")) {
            Client c = login(u);
            for (String p : pages) {
                int code = c.get(p).statusCode();
                if (code >= 500) bad.add(u + " " + p + " " + code);
            }
        }
        return bad;
    }

    static int run() throws Exception {
        System.setProperty("stockyard.db", Files.createTempDirectory("stockyard").resolve("selfcheck.db").toString());
        System.clearProperty("stockyard.now");
        System.setProperty("stockyard.now", "2026-09-07");
        Db.reset();
        var server = Stockyard.start(0);
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        if (!new TreeSet<>(CASES.keySet()).equals(new TreeSet<>(Bugs.ALL))) { System.out.println("bugs.json and selfcheck disagree"); return 1; }
        int fails = 0;
        System.out.printf("%-5s %-28s %-28s %s%n", "bug", "clean", "bug on", "result");
        for (String id : Bugs.ALL) {
            Case k = CASES.get(id);
            String others = Bugs.ALL.stream().filter(x -> !x.equals(id)).collect(Collectors.joining(","));
            var clean = run("", k.fn());
            var buggy = run(id, k.fn());
            var oth = run(others, k.fn());
            boolean ok = clean.equals(k.clean()) && buggy.equals(k.bug()) && oth.equals(k.clean());
            if (!ok) fails++;
            System.out.printf("%-5s %-28s %-28s %s%n", id, clean, buggy, ok ? "PASS" : "FAIL (others-on: " + oth + ")");
        }
        var bad = crawl();
        System.out.println("all-bugs crawl: " + (bad.isEmpty() ? "PASS (no 5xx)" : "FAIL " + bad));
        if (!bad.isEmpty()) fails++;
        server.stop(0);
        System.out.println();
        System.out.println(fails == 0 ? "ALL PASS" : fails + " FAILURE(S)");
        return fails == 0 ? 0 : 1;
    }
}
