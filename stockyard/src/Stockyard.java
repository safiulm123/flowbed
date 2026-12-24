// Stockyard: a warehouse inventory app used as a QA test bed. Bugs are switched in Bugs.java only.
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.regex.*;

public final class Stockyard {
    static final String TRUTH_TOKEN = Optional.ofNullable(System.getenv("STOCKYARD_TRUTH_TOKEN")).orElse("stockyard-truth");
    static final Map<String, Session> sessions = new HashMap<>();
    static final Object LOCK = new Object();

    static final class Session { long userId; List<String> flash = new ArrayList<>(); }

    static long L(Object o) { return Db.L(o); }
    static String S(Object o) { return Db.S(o); }

    static String h(Object o) {
        String s = S(o);
        StringBuilder b = new StringBuilder(s.length());
        for (char c : s.toCharArray()) {
            switch (c) {
                case '<' -> b.append("&lt;");
                case '>' -> b.append("&gt;");
                case '&' -> b.append("&amp;");
                case '"' -> b.append("&quot;");
                case '\'' -> b.append("&#39;");
                default -> b.append(c);
            }
        }
        return b.toString();
    }

    // ------------------------------------------------------------ request
    static final class Req {
        final HttpExchange ex;
        final String method, path;
        final Map<String, String> query, form;
        String sid;
        Logic.User user;
        Matcher m;

        Req(HttpExchange ex) throws IOException {
            this.ex = ex;
            this.method = ex.getRequestMethod();
            this.path = ex.getRequestURI().getPath();
            this.query = parse(ex.getRequestURI().getRawQuery());
            this.form = method.equals("POST") ? parse(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)) : Map.of();
        }

        long id() { return Long.parseLong(m.group(1)); }
        String f(String k) { return form.getOrDefault(k, ""); }
        long fl(String k) { try { return Long.parseLong(f(k).trim()); } catch (NumberFormatException e) { return 0; } }
        boolean is(String... roles) { return Logic.is(user, roles); }
    }

    static Map<String, String> parse(String raw) {
        Map<String, String> m = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) return m;
        for (String kv : raw.split("&")) {
            int i = kv.indexOf('=');
            String k = URLDecoder.decode(i < 0 ? kv : kv.substring(0, i), StandardCharsets.UTF_8);
            String v = i < 0 ? "" : URLDecoder.decode(kv.substring(i + 1), StandardCharsets.UTF_8);
            m.putIfAbsent(k, v);
        }
        return m;
    }

    static void send(Req r, int code, String type, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        r.ex.getResponseHeaders().set("Content-Type", type);
        r.ex.sendResponseHeaders(code, b.length == 0 ? -1 : b.length);
        if (b.length > 0) try (OutputStream o = r.ex.getResponseBody()) { o.write(b); }
        r.ex.close();
    }

    static void redirect(Req r, String to) throws IOException {
        r.ex.getResponseHeaders().set("Location", to);
        r.ex.sendResponseHeaders(303, -1);
        r.ex.close();
    }

    static void back(Req r, String def) throws IOException {
        String n = r.f("next");
        redirect(r, n.startsWith("/") && !n.startsWith("//") ? n : def);
    }

    static void flash(Req r, String msg) {
        Session s = sessions.get(r.sid);
        if (s != null) s.flash.add(msg);
    }

    static void page(Req r, int code, String title, String body) throws IOException {
        StringBuilder b = new StringBuilder();
        b.append("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">")
         .append("<title>").append(h(title)).append(" · Stockyard</title><link rel=\"stylesheet\" href=\"/style.css\"></head><body>");
        if (r.user != null) {
            var u = r.user;
            long n = Db.num("SELECT COUNT(*) FROM notifications WHERE user_id=?", u.id());
            b.append("<header class=\"top\"><a class=\"brand\" href=\"/\">Stock<span>yard</span></a><nav aria-label=\"Main\">")
             .append("<a href=\"/\">Dashboard</a><a href=\"/products\">Products</a><a href=\"/bins\">Bins</a><a href=\"/inbound\">Inbound</a><a href=\"/orders\">Orders</a>");
            if (r.is("clerk")) b.append("<a href=\"/transfers\">Transfers</a>");
            b.append("<a href=\"/counts\">Counts</a><a href=\"/returns\">Returns</a>")
             .append("<a href=\"/notifications\">Notifications <span class=\"pill\">").append(n).append("</span></a>");
            if (u.role().equals("admin")) b.append("<a href=\"/audit\">Audit log</a>");
            b.append("</nav><div class=\"who\"><strong>").append(h(u.name())).append("</strong> <span class=\"muted\">").append(h(u.role()))
             .append(" · today ").append(Db.todayStr()).append("</span><form method=\"post\" action=\"/logout\"><button class=\"link\">Sign out</button></form></div></header>")
             .append("<main class=\"main\">");
            Session s = sessions.get(r.sid);
            if (s != null) {
                for (String f : s.flash) b.append("<p class=\"flash\" role=\"status\">").append(h(f)).append("</p>");
                s.flash.clear();
            }
            b.append(body).append("</main>");
        } else {
            b.append("<main class=\"center\">").append(body).append("</main>");
        }
        b.append("</body></html>");
        send(r, code, "text/html; charset=utf-8", b.toString());
    }

    static void error(Req r, Logic.Refused e) throws IOException {
        String title = switch (e.code) { case 403 -> "Not allowed"; case 404 -> "Not found"; default -> "Action refused"; };
        page(r, e.code, title, "<section class=\"card\"><h1>" + title + "</h1><p class=\"flash err\" role=\"alert\">" + h(e.getMessage())
            + "</p><p><a href=\"" + (r.user == null ? "/login\">Sign in" : "/\">Back to dashboard") + "</a></p></section>");
    }

    interface Action { String run(); }

    // Run one state-changing rule in a transaction; a refused action rolls back and changes nothing.
    static boolean act(Req r, Action a) throws IOException {
        try {
            Db.conn.setAutoCommit(false);
            String msg = a.run();
            Db.conn.commit();
            if (msg != null) flash(r, msg);
            return true;
        } catch (Logic.Refused e) {
            try { Db.conn.rollback(); } catch (Exception ignored) {}
            error(r, e);
            return false;
        } catch (RuntimeException | java.sql.SQLException e) {
            try { Db.conn.rollback(); } catch (Exception ignored) {}
            throw e instanceof RuntimeException re ? re : new RuntimeException(e);
        } finally {
            try { Db.conn.setAutoCommit(true); } catch (Exception ignored) {}
        }
    }

    // ------------------------------------------------------------ html snippets
    static String select(String name, String label, List<Map<String, Object>> rows, String valueCol, String textCol, String chosen) {
        StringBuilder b = new StringBuilder("<label>").append(h(label)).append(" <select name=\"").append(name).append("\" required><option value=\"\">Choose</option>");
        for (var row : rows) {
            String v = S(row.get(valueCol));
            b.append("<option value=\"").append(h(v)).append("\"").append(v.equals(chosen) ? " selected" : "").append(">").append(h(row.get(textCol))).append("</option>");
        }
        return b.append("</select></label>").toString();
    }

    static List<Map<String, Object>> productOptions() { return Db.rows("SELECT id, sku || ' ' || name AS label FROM products ORDER BY sku"); }
    static List<Map<String, Object>> binOptions(boolean withQuarantine) {
        return Db.rows("SELECT id, code || ' (' || zone || ')' AS label FROM bins" + (withQuarantine ? "" : " WHERE zone!='Quarantine'") + " ORDER BY code");
    }

    static String badge(Object s) { return "<span class=\"badge\">" + h(s) + "</span>"; }
    static String table(String head, StringBuilder rows, int cols, String empty) {
        return "<table><thead><tr>" + head + "</tr></thead><tbody>" + (rows.length() == 0 ? "<tr><td colspan=\"" + cols + "\" class=\"muted\">" + empty + "</td></tr>" : rows) + "</tbody></table>";
    }
    static String th(String... cols) {
        StringBuilder b = new StringBuilder();
        for (String c : cols) b.append("<th>").append(c).append("</th>");
        return b.toString();
    }
    static String hidden(String next) { return "<input type=\"hidden\" name=\"next\" value=\"" + h(next) + "\">"; }

    // ------------------------------------------------------------ pages
    static void login(Req r) throws IOException {
        String err = null;
        if (r.method.equals("POST")) {
            var u = Db.one("SELECT * FROM users WHERE username=?", r.f("username").trim().toLowerCase());
            if (u != null && Db.check(S(u.get("password")), r.f("password"))) {
                byte[] rnd = new byte[16];
                new SecureRandom().nextBytes(rnd);
                String sid = HexFormat.of().formatHex(rnd);
                Session s = new Session();
                s.userId = L(u.get("id"));
                sessions.put(sid, s);
                r.ex.getResponseHeaders().add("Set-Cookie", "stockyard_session=" + sid + "; Path=/; HttpOnly; SameSite=Lax");
                String next = r.query.getOrDefault("next", "/");
                redirect(r, next.startsWith("/") && !next.startsWith("//") ? next : "/");
                return;
            }
            err = "Wrong username or password";
        }
        String action = "/login" + (r.query.containsKey("next") ? "?next=" + URLEncoder.encode(r.query.get("next"), StandardCharsets.UTF_8) : "");
        page(r, err == null ? 200 : 401, "Sign in", "<form class=\"card login\" method=\"post\" action=\"" + h(action) + "\"><p class=\"brand dark\">Stock<span>yard</span></p><h1>Sign in</h1>"
            + (err == null ? "" : "<p class=\"flash err\" role=\"alert\">" + err + "</p>")
            + "<label>Username <input name=\"username\" autocomplete=\"username\" required></label><label>Password <input name=\"password\" type=\"password\" autocomplete=\"current-password\" required></label>"
            + "<button class=\"btn\">Sign in</button></form>");
    }

    static String reorderCard() {
        StringBuilder rows = new StringBuilder();
        for (var p : Db.rows("SELECT * FROM products ORDER BY sku")) {
            if (!Logic.needsReorder(p)) continue;
            rows.append("<tr><td>").append(h(p.get("sku"))).append("</td><td>").append(h(p.get("name"))).append("</td><td>")
                .append(Logic.available(L(p.get("id")))).append("</td><td>").append(p.get("reorder_point")).append("</td></tr>");
        }
        return "<section class=\"card\"><h2>Reorder needed</h2>" + table(th("SKU", "Product", "Available", "Reorder point"), rows, 4, "Nothing to reorder.") + "</section>";
    }

    static void dashboard(Req r) throws IOException {
        StringBuilder b = new StringBuilder("<h1>Dashboard</h1>");
        String role = r.user.role();
        if (role.equals("sales") || role.equals("admin")) {
            StringBuilder rows = new StringBuilder();
            for (var o : Db.rows("SELECT * FROM orders WHERE status='New' ORDER BY id"))
                rows.append("<tr><td><a href=\"/orders/").append(o.get("id")).append("\">#").append(o.get("id")).append("</a></td><td>").append(h(o.get("customer")))
                    .append("</td><td><form method=\"post\" action=\"/orders/").append(o.get("id")).append("/allocate\">").append(hidden("/"))
                    .append("<button class=\"btn small\">Allocate order #").append(o.get("id")).append("</button></form></td></tr>");
            b.append("<p><a class=\"btn\" href=\"/orders/new\">New order</a></p><section class=\"card\"><h2>New orders to allocate</h2>")
             .append(table(th("Order", "Customer", "Action"), rows, 3, "None.")).append("</section>");
        }
        if (role.equals("picker") || role.equals("admin")) {
            StringBuilder rows = new StringBuilder();
            for (var o : Db.rows("SELECT o.*, (SELECT SUM(qty_picked) FROM order_lines WHERE order_id=o.id) AS picked, (SELECT SUM(qty) FROM order_lines WHERE order_id=o.id) AS total FROM orders o WHERE status='Allocated' ORDER BY id"))
                rows.append("<tr><td><a href=\"/orders/").append(o.get("id")).append("\">#").append(o.get("id")).append("</a></td><td>").append(h(o.get("customer")))
                    .append("</td><td>").append(o.get("picked")).append(" of ").append(o.get("total")).append("</td></tr>");
            b.append("<section class=\"card\"><h2>Orders to pick</h2>").append(table(th("Order", "Customer", "Units picked"), rows, 3, "Nothing to pick.")).append("</section>");
        }
        if (role.equals("clerk") || role.equals("admin")) {
            StringBuilder rows = new StringBuilder();
            for (var i : Db.rows("SELECT * FROM inbound WHERE status!='Received' ORDER BY expected_on, id"))
                rows.append("<tr><td><a href=\"/inbound/").append(i.get("id")).append("\">#").append(i.get("id")).append("</a></td><td>").append(h(i.get("supplier")))
                    .append("</td><td>").append(i.get("expected_on")).append("</td><td>").append(badge(i.get("status"))).append("</td></tr>");
            b.append("<section class=\"card\"><h2>Inbound to receive</h2>").append(table(th("Inbound", "Supplier", "Expected", "Status"), rows, 4, "Nothing expected.")).append("</section>");
        }
        if (role.equals("manager") || role.equals("admin")) {
            long adj = Db.num("SELECT COUNT(*) FROM adjustments WHERE status='Pending'");
            long ret = Db.num("SELECT COUNT(*) FROM returns WHERE status='Received'");
            b.append("<section class=\"card\"><h2>Waiting for you</h2><ul class=\"feed\"><li><a href=\"/counts\">Count adjustments pending approval: ").append(adj)
             .append("</a></li><li><a href=\"/returns\">Returns waiting for a decision: ").append(ret).append("</a></li></ul></section>");
        }
        b.append(reorderCard());
        page(r, 200, "Dashboard", b.toString());
    }

    static void products(Req r) throws IOException {
        StringBuilder rows = new StringBuilder();
        for (var p : Db.rows("SELECT * FROM products ORDER BY sku")) {
            long id = L(p.get("id"));
            StringBuilder bins = new StringBuilder();
            for (var s : Db.rows("SELECT b.code, s.qty FROM stock s JOIN bins b ON b.id=s.bin_id WHERE s.product_id=? AND s.qty!=0 ORDER BY b.code", id))
                bins.append(bins.length() == 0 ? "" : ", ").append(h(s.get("code"))).append(": ").append(s.get("qty"));
            rows.append("<tr><td>").append(h(p.get("sku"))).append("</td><td>").append(h(p.get("name"))).append("</td><td>").append(Logic.onHand(id))
                .append("</td><td>").append(Logic.allocated(id, 0)).append("</td><td>").append(Logic.available(id)).append("</td><td>").append(p.get("reorder_point"))
                .append("</td><td>").append(bins).append("</td></tr>");
        }
        page(r, 200, "Products", "<h1>Products</h1><section class=\"card\">" + table(th("SKU", "Product", "On hand", "Allocated", "Available", "Reorder point", "Bins"), rows, 7, "No products.")
            + "<p class=\"muted\">On hand counts Pick and Bulk bins only; Quarantine stock cannot be sold until a manager restocks it. Available = on hand - allocated to open orders.</p></section>");
    }

    static void bins(Req r) throws IOException {
        StringBuilder b = new StringBuilder("<h1>Bins</h1>");
        for (var bin : Db.rows("SELECT * FROM bins ORDER BY code")) {
            StringBuilder rows = new StringBuilder();
            for (var s : Db.rows("SELECT p.sku, p.name, s.qty FROM stock s JOIN products p ON p.id=s.product_id WHERE s.bin_id=? AND s.qty!=0 ORDER BY p.sku", bin.get("id")))
                rows.append("<tr><td>").append(h(s.get("sku"))).append("</td><td>").append(h(s.get("name"))).append("</td><td>").append(s.get("qty")).append("</td></tr>");
            b.append("<section class=\"card\"><h2>").append(h(bin.get("code"))).append(" <span class=\"muted\">").append(h(bin.get("zone"))).append("</span></h2>")
             .append(table(th("SKU", "Product", "Qty"), rows, 3, "Empty.")).append("</section>");
        }
        page(r, 200, "Bins", b.toString());
    }

    static void inboundList(Req r) throws IOException {
        StringBuilder rows = new StringBuilder();
        for (var i : Db.rows("SELECT * FROM inbound ORDER BY id DESC"))
            rows.append("<tr><td><a href=\"/inbound/").append(i.get("id")).append("\">#").append(i.get("id")).append("</a></td><td>").append(h(i.get("supplier")))
                .append("</td><td>").append(i.get("expected_on")).append("</td><td>").append(badge(i.get("status"))).append("</td></tr>");
        page(r, 200, "Inbound", "<h1>Inbound shipments</h1><section class=\"card\">" + table(th("Inbound", "Supplier", "Expected", "Status"), rows, 4, "None.") + "</section>");
    }

    static void inbound(Req r) throws IOException {
        var i = Db.one("SELECT * FROM inbound WHERE id=?", r.id());
        if (i == null) throw Logic.refuse(404, "Inbound shipment not found");
        boolean can = r.is("clerk") && !S(i.get("status")).equals("Received");
        StringBuilder rows = new StringBuilder();
        for (var l : Db.rows("SELECT l.*, p.sku, p.name FROM inbound_lines l JOIN products p ON p.id=l.product_id WHERE inbound_id=? ORDER BY l.id", i.get("id"))) {
            long remaining = L(l.get("qty_expected")) - L(l.get("qty_received"));
            rows.append("<tr><td>").append(h(l.get("sku"))).append("</td><td>").append(h(l.get("name"))).append("</td><td>").append(l.get("qty_received")).append(" of ")
                .append(l.get("qty_expected")).append("</td><td>");
            if (can && remaining > 0)
                rows.append("<form class=\"inline\" method=\"post\" action=\"/inbound/lines/").append(l.get("id")).append("/receive\">")
                    .append("<label>Quantity <input name=\"qty\" type=\"number\" min=\"1\" value=\"").append(remaining).append("\" required></label>")
                    .append(select("bin_id", "Into bin", binOptions(false), "id", "label", "")).append("<button class=\"btn small\">Receive ").append(h(l.get("sku"))).append("</button></form>");
            rows.append("</td></tr>");
        }
        page(r, 200, "Inbound #" + i.get("id"), "<p class=\"crumbs\"><a href=\"/inbound\">Inbound</a> / #" + i.get("id") + "</p><h1>Inbound #" + i.get("id") + " " + badge(i.get("status"))
            + "</h1><section class=\"card\"><dl><dt>Supplier</dt><dd>" + h(i.get("supplier")) + "</dd><dt>Expected</dt><dd>" + i.get("expected_on") + "</dd></dl>"
            + table(th("SKU", "Product", "Received", can ? "Receive" : ""), rows, 4, "No lines.") + "</section>");
    }

    static void orderList(Req r) throws IOException {
        StringBuilder rows = new StringBuilder();
        for (var o : Db.rows("SELECT o.*, (SELECT COUNT(*) FROM order_lines WHERE order_id=o.id) AS n FROM orders o ORDER BY id DESC"))
            rows.append("<tr><td><a href=\"/orders/").append(o.get("id")).append("\">#").append(o.get("id")).append("</a></td><td>").append(h(o.get("customer")))
                .append("</td><td>").append(o.get("n")).append("</td><td>").append(o.get("created_on")).append("</td><td>").append(badge(o.get("status"))).append("</td></tr>");
        page(r, 200, "Orders", "<h1>Orders</h1>" + (r.is("sales") ? "<p><a class=\"btn\" href=\"/orders/new\">New order</a></p>" : "")
            + "<section class=\"card\">" + table(th("Order", "Customer", "Lines", "Created", "Status"), rows, 5, "No orders.") + "</section>");
    }

    static void orderNew(Req r) throws IOException {
        if (!r.is("sales")) throw Logic.refuse(403, "Only sales can create orders");
        if (r.method.equals("POST")) {
            List<long[]> lines = new ArrayList<>();
            for (int i = 1; i <= 3; i++) {
                long p = r.fl("product_" + i);
                String q = r.f("qty_" + i).trim();
                if (p == 0 && q.isEmpty()) continue;
                long n;
                try { n = Long.parseLong(q); } catch (NumberFormatException e) { n = 0; }
                if (p == 0 || n <= 0) throw Logic.refuse(422, "Line " + i + " needs a product and a quantity above 0");
                lines.add(new long[]{p, n});
            }
            long[] id = {0};
            if (act(r, () -> { id[0] = Logic.createOrder(r.user, r.f("customer"), lines); return "Order #" + id[0] + " created"; })) redirect(r, "/orders/" + id[0]);
            return;
        }
        StringBuilder b = new StringBuilder("<p class=\"crumbs\"><a href=\"/orders\">Orders</a> / New</p><h1>New order</h1><form class=\"card form\" method=\"post\" action=\"/orders/new\">")
            .append("<label>Customer <input name=\"customer\" required></label>");
        for (int i = 1; i <= 3; i++)
            b.append("<fieldset><legend>Line ").append(i).append(i > 1 ? " (optional)" : "").append("</legend>")
             .append(select("product_" + i, "Product", productOptions(), "id", "label", "").replace(" required", ""))
             .append("<label>Quantity <input name=\"qty_").append(i).append("\" type=\"number\" min=\"1\"></label></fieldset>");
        page(r, 200, "New order", b.append("<button class=\"btn\">Create order</button></form>").toString());
    }

    static void order(Req r) throws IOException {
        var o = Logic.order(r.id());
        long id = L(o.get("id"));
        String st = S(o.get("status"));
        boolean pickable = r.is("picker") && st.equals("Allocated");
        boolean returnable = r.is("sales") && st.equals("Shipped");
        StringBuilder rows = new StringBuilder();
        for (var l : Logic.lines(id)) {
            long remaining = L(l.get("qty")) - L(l.get("qty_picked"));
            long returned = Db.num("SELECT COALESCE(SUM(qty),0) FROM returns WHERE order_line_id=?", l.get("id"));
            rows.append("<tr><td>").append(h(l.get("sku"))).append("</td><td>").append(h(l.get("name"))).append("</td><td>").append(l.get("qty")).append("</td><td>")
                .append(l.get("qty_picked")).append(" of ").append(l.get("qty")).append("</td><td>").append(returned).append("</td><td>");
            if (pickable && remaining > 0) {
                var bins = Db.rows("SELECT b.id, b.code || ' (' || s.qty || ' in bin)' AS label FROM stock s JOIN bins b ON b.id=s.bin_id WHERE s.product_id=? AND s.qty>0 AND b.zone!='Quarantine' ORDER BY b.code", l.get("product_id"));
                rows.append("<form class=\"inline\" method=\"post\" action=\"/orders/lines/").append(l.get("id")).append("/pick\">").append(select("bin_id", "From bin", bins, "id", "label", ""))
                    .append("<label>Quantity <input name=\"qty\" type=\"number\" min=\"1\" value=\"").append(remaining).append("\" required></label><button class=\"btn small\">Pick ")
                    .append(h(l.get("sku"))).append("</button></form>");
            }
            if (returnable && L(l.get("qty_picked")) - returned > 0)
                rows.append("<form class=\"inline\" method=\"post\" action=\"/orders/lines/").append(l.get("id")).append("/return\"><label>Quantity <input name=\"qty\" type=\"number\" min=\"1\" required></label>")
                    .append("<label>Reason <input name=\"reason\" required></label><button class=\"btn small ghost\">Return ").append(h(l.get("sku"))).append("</button></form>");
            rows.append("</td></tr>");
        }
        StringBuilder actions = new StringBuilder("<div class=\"actions\">");
        if (st.equals("New") && r.is("sales", "manager"))
            actions.append("<form method=\"post\" action=\"/orders/").append(id).append("/allocate\"><button class=\"btn\">Allocate stock</button></form>");
        if ((st.equals("New") || st.equals("Allocated")) && r.is("sales", "manager"))
            actions.append("<form method=\"post\" action=\"/orders/").append(id).append("/cancel\"><button class=\"btn danger\">Cancel order</button></form>");
        if (pickable && Logic.fullyPicked(id))
            actions.append("<form method=\"post\" action=\"/orders/").append(id).append("/ship\"><button class=\"btn\">Ship order</button></form>");
        actions.append("</div>");
        page(r, 200, "Order #" + id, "<p class=\"crumbs\"><a href=\"/orders\">Orders</a> / #" + id + "</p><h1>Order #" + id + " " + badge(st) + "</h1><section class=\"card\"><dl><dt>Customer</dt><dd>"
            + h(o.get("customer")) + "</dd><dt>Created</dt><dd>" + o.get("created_on") + "</dd>" + (o.get("shipped_on") == null ? "" : "<dt>Shipped</dt><dd>" + o.get("shipped_on") + "</dd>")
            + "</dl>" + actions + "</section><section class=\"card\"><h2>Lines</h2>" + table(th("SKU", "Product", "Ordered", "Picked", "Returned", ""), rows, 6, "No lines.") + "</section>");
    }

    static void transfers(Req r) throws IOException {
        if (!r.is("clerk")) throw Logic.refuse(403, "Only a warehouse clerk can move stock");
        if (r.method.equals("POST")) {
            if (act(r, () -> Logic.transfer(r.user, r.fl("product_id"), r.fl("from_bin"), r.fl("to_bin"), r.f("qty")))) redirect(r, "/transfers");
            return;
        }
        page(r, 200, "Transfers", "<h1>Move stock between bins</h1><form class=\"card form\" method=\"post\" action=\"/transfers\">" + select("product_id", "Product", productOptions(), "id", "label", "")
            + select("from_bin", "From bin", binOptions(false), "id", "label", "") + select("to_bin", "To bin", binOptions(false), "id", "label", "")
            + "<label>Quantity <input name=\"qty\" type=\"number\" min=\"1\" required></label><button class=\"btn\">Move stock</button></form>");
    }

    static void counts(Req r) throws IOException {
        if (r.method.equals("POST")) {
            if (act(r, () -> Logic.count(r.user, r.fl("product_id"), r.fl("bin_id"), r.f("counted")))) redirect(r, "/counts");
            return;
        }
        StringBuilder b = new StringBuilder("<h1>Cycle counts</h1>");
        if (r.is("clerk"))
            b.append("<form class=\"card form\" method=\"post\" action=\"/counts\"><h2>Record a count</h2>").append(select("product_id", "Product", productOptions(), "id", "label", ""))
             .append(select("bin_id", "Bin", binOptions(true), "id", "label", "")).append("<label>Counted quantity <input name=\"counted\" type=\"number\" min=\"0\" required></label>")
             .append("<button class=\"btn\">Record count</button><p class=\"muted\">Variances of up to 2 units either way are applied at once; larger ones need a manager's approval.</p></form>");
        StringBuilder rows = new StringBuilder();
        boolean mgr = r.is("manager");
        for (var a : Db.rows("SELECT a.*, p.sku, b.code, u.name AS counter FROM adjustments a JOIN products p ON p.id=a.product_id JOIN bins b ON b.id=a.bin_id JOIN users u ON u.id=a.counted_by ORDER BY a.id DESC")) {
            rows.append("<tr><td>#").append(a.get("id")).append("</td><td>").append(h(a.get("sku"))).append("</td><td>").append(h(a.get("code"))).append("</td><td>").append(a.get("system_qty"))
                .append("</td><td>").append(a.get("counted_qty")).append("</td><td>").append(Logic.signed(L(a.get("variance")))).append("</td><td>").append(h(a.get("counter")))
                .append("</td><td>").append(badge(a.get("status"))).append("</td><td>");
            if (mgr && S(a.get("status")).equals("Pending"))
                rows.append("<form class=\"inline\" method=\"post\" action=\"/adjustments/").append(a.get("id")).append("/approve\"><button class=\"btn small\">Approve adjustment #").append(a.get("id"))
                    .append("</button></form> <form class=\"inline\" method=\"post\" action=\"/adjustments/").append(a.get("id")).append("/reject\"><button class=\"btn small ghost\">Reject adjustment #")
                    .append(a.get("id")).append("</button></form>");
            rows.append("</td></tr>");
        }
        b.append("<section class=\"card\"><h2>Adjustments</h2>").append(table(th("#", "SKU", "Bin", "System", "Counted", "Variance", "Counted by", "Status", ""), rows, 9, "None.")).append("</section>");
        page(r, 200, "Counts", b.toString());
    }

    static void returnsPage(Req r) throws IOException {
        StringBuilder rows = new StringBuilder();
        boolean mgr = r.is("manager");
        for (var x : Db.rows("SELECT r.*, p.sku, b.code, l.order_id FROM returns r JOIN order_lines l ON l.id=r.order_line_id JOIN products p ON p.id=l.product_id JOIN bins b ON b.id=r.bin_id ORDER BY r.id DESC")) {
            rows.append("<tr><td>#").append(x.get("id")).append("</td><td><a href=\"/orders/").append(x.get("order_id")).append("\">#").append(x.get("order_id")).append("</a></td><td>")
                .append(h(x.get("sku"))).append("</td><td>").append(x.get("qty")).append("</td><td>").append(h(x.get("reason"))).append("</td><td>").append(h(x.get("code")))
                .append("</td><td>").append(badge(x.get("status"))).append("</td><td>");
            if (mgr && S(x.get("status")).equals("Received"))
                rows.append("<form class=\"inline\" method=\"post\" action=\"/returns/").append(x.get("id")).append("/restock\">").append(select("bin_id", "To bin", binOptions(false), "id", "label", ""))
                    .append("<button class=\"btn small\">Restock return #").append(x.get("id")).append("</button></form> <form class=\"inline\" method=\"post\" action=\"/returns/")
                    .append(x.get("id")).append("/scrap\"><button class=\"btn small ghost\">Scrap return #").append(x.get("id")).append("</button></form>");
            rows.append("</td></tr>");
        }
        page(r, 200, "Returns", "<h1>Returns</h1><p class=\"muted\">Sales records returns from a shipped order's page. Returned goods wait in Quarantine until a manager restocks or scraps them.</p><section class=\"card\">"
            + table(th("#", "Order", "SKU", "Qty", "Reason", "Bin", "Status", ""), rows, 8, "No returns.") + "</section>");
    }

    static void notifications(Req r) throws IOException {
        StringBuilder b = new StringBuilder();
        for (var n : Db.rows("SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC", r.user.id()))
            b.append("<li>").append(n.get("created_on")).append(": ").append(h(n.get("message"))).append("</li>");
        page(r, 200, "Notifications", "<h1>Notifications</h1><section class=\"card\"><ul class=\"feed\">" + (b.length() == 0 ? "<li class=\"muted\">No notifications.</li>" : b) + "</ul></section>");
    }

    static void audit(Req r) throws IOException {
        if (!r.user.role().equals("admin")) throw Logic.refuse(403, "Only an admin can read the audit log");
        StringBuilder rows = new StringBuilder();
        for (var a : Db.rows("SELECT a.*, u.name FROM audit a JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC"))
            rows.append("<tr><td>").append(a.get("id")).append("</td><td>").append(a.get("created_on")).append("</td><td>").append(h(a.get("name"))).append("</td><td>").append(h(a.get("action")))
                .append("</td><td>").append(h(a.get("entity"))).append(" #").append(a.get("entity_id")).append("</td><td><code>").append(h(a.get("before"))).append("</code></td><td><code>")
                .append(h(a.get("after"))).append("</code></td></tr>");
        page(r, 200, "Audit log", "<h1>Audit log</h1><section class=\"card\">" + table(th("#", "Date", "Who", "Action", "Record", "Before", "After"), rows, 7, "Empty.") + "</section>");
    }

    // ------------------------------------------------------------ routing
    interface Handler { void handle(Req r) throws IOException; }
    record Route(String method, Pattern pattern, boolean auth, Handler h) {}
    static final List<Route> ROUTES = new ArrayList<>();

    static void route(String method, String regex, boolean auth, Handler h) { ROUTES.add(new Route(method, Pattern.compile(regex), auth, h)); }

    static Handler post(Action0 a, String backTo) {
        return r -> { if (act(r, () -> a.run(r))) back(r, backTo.replace("{id}", r.m.groupCount() > 0 ? r.m.group(1) : "")); };
    }
    interface Action0 { String run(Req r); }

    static {
        route("GET", "/login", false, Stockyard::login);
        route("POST", "/login", false, Stockyard::login);
        route("POST", "/logout", false, r -> { sessions.remove(r.sid); r.ex.getResponseHeaders().add("Set-Cookie", "stockyard_session=; Path=/; Max-Age=0"); redirect(r, "/login"); });
        route("GET", "/", true, Stockyard::dashboard);
        route("GET", "/products", true, Stockyard::products);
        route("GET", "/bins", true, Stockyard::bins);
        route("GET", "/inbound", true, Stockyard::inboundList);
        route("GET", "/inbound/(\\d+)", true, Stockyard::inbound);
        route("POST", "/inbound/lines/(\\d+)/receive", true, r -> {
            long inb = L(Optional.ofNullable(Db.one("SELECT inbound_id FROM inbound_lines WHERE id=?", r.id())).map(m -> m.get("inbound_id")).orElse(0L));
            if (act(r, () -> Logic.receive(r.user, r.id(), r.f("qty"), r.fl("bin_id")))) back(r, "/inbound/" + inb);
        });
        route("GET", "/orders", true, Stockyard::orderList);
        route("GET", "/orders/new", true, Stockyard::orderNew);
        route("POST", "/orders/new", true, Stockyard::orderNew);
        route("GET", "/orders/(\\d+)", true, Stockyard::order);
        route("POST", "/orders/(\\d+)/allocate", true, post(r -> Logic.allocate(r.user, r.id()), "/orders/{id}"));
        route("POST", "/orders/(\\d+)/cancel", true, post(r -> Logic.cancelOrder(r.user, r.id()), "/orders/{id}"));
        route("POST", "/orders/(\\d+)/ship", true, post(r -> Logic.ship(r.user, r.id()), "/orders/{id}"));
        route("POST", "/orders/lines/(\\d+)/pick", true, r -> {
            long o = L(Optional.ofNullable(Db.one("SELECT order_id FROM order_lines WHERE id=?", r.id())).map(m -> m.get("order_id")).orElse(0L));
            if (act(r, () -> Logic.pick(r.user, r.id(), r.fl("bin_id"), r.f("qty")))) back(r, "/orders/" + o);
        });
        route("POST", "/orders/lines/(\\d+)/return", true, r -> {
            long o = L(Optional.ofNullable(Db.one("SELECT order_id FROM order_lines WHERE id=?", r.id())).map(m -> m.get("order_id")).orElse(0L));
            if (act(r, () -> Logic.createReturn(r.user, r.id(), r.f("qty"), r.f("reason")))) back(r, "/orders/" + o);
        });
        route("GET", "/transfers", true, Stockyard::transfers);
        route("POST", "/transfers", true, Stockyard::transfers);
        route("GET", "/counts", true, Stockyard::counts);
        route("POST", "/counts", true, Stockyard::counts);
        route("POST", "/adjustments/(\\d+)/approve", true, post(r -> Logic.decideAdjustment(r.user, r.id(), true), "/counts"));
        route("POST", "/adjustments/(\\d+)/reject", true, post(r -> Logic.decideAdjustment(r.user, r.id(), false), "/counts"));
        route("GET", "/returns", true, Stockyard::returnsPage);
        route("POST", "/returns/(\\d+)/restock", true, post(r -> Logic.decideReturn(r.user, r.id(), true, r.fl("bin_id")), "/returns"));
        route("POST", "/returns/(\\d+)/scrap", true, post(r -> Logic.decideReturn(r.user, r.id(), false, 0), "/returns"));
        route("GET", "/notifications", true, Stockyard::notifications);
        route("GET", "/audit", true, Stockyard::audit);
        route("GET", "/style.css", false, r -> send(r, 200, "text/css", Files.readString(Path.of("public", "style.css"))));
        route("POST", "/__reset", false, r -> { Db.reset(); sessions.clear(); send(r, 200, "application/json", "{\"ok\":true,\"now\":\"" + Db.todayStr() + "\"}"); });
        route("GET", "/__truth/state", false, r -> {
            if (!TRUTH_TOKEN.equals(r.query.get("token"))) { send(r, 404, "text/plain", "Not found"); return; }
            Map<String, Object> out = new TreeMap<>();
            for (var t : Db.rows("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")) {
                var rs = Db.rows("SELECT * FROM " + t.get("name") + " ORDER BY id");
                rs.forEach(m -> m.remove("password"));
                out.put(S(t.get("name")), rs);
            }
            send(r, 200, "application/json", Json.value(out));
        });
        route("GET", "/__truth/bugs", false, r -> {
            if (!TRUTH_TOKEN.equals(r.query.get("token"))) { send(r, 404, "text/plain", "Not found"); return; }
            send(r, 200, "application/json", Json.value(Map.of("active", Bugs.active())));
        });
    }

    static void dispatch(HttpExchange ex) throws IOException {
        synchronized (LOCK) {
            Req r = new Req(ex);
            try {
                String cookie = Optional.ofNullable(ex.getRequestHeaders().getFirst("Cookie")).orElse("");
                for (String c : cookie.split(";")) {
                    String[] kv = c.trim().split("=", 2);
                    if (kv.length == 2 && kv[0].equals("stockyard_session") && sessions.containsKey(kv[1])) {
                        r.sid = kv[1];
                        var u = Db.one("SELECT * FROM users WHERE id=?", sessions.get(kv[1]).userId);
                        if (u != null) r.user = new Logic.User(L(u.get("id")), S(u.get("username")), S(u.get("name")), S(u.get("role")));
                    }
                }
                for (Route rt : ROUTES) {
                    Matcher m = rt.pattern().matcher(r.path);
                    if (!m.matches()) continue;
                    if (!rt.method().equals(r.method)) continue;
                    r.m = m;
                    if (rt.auth() && r.user == null) {
                        redirect(r, r.method.equals("GET") ? "/login?next=" + URLEncoder.encode(ex.getRequestURI().toString(), StandardCharsets.UTF_8) : "/login");
                        return;
                    }
                    rt.h().handle(r);
                    return;
                }
                if (r.user == null) send(r, 404, "text/plain", "Not found");
                else error(r, Logic.refuse(404, "There is no page at this address"));
            } catch (Logic.Refused e) {
                error(r, e);
            } catch (Exception e) {
                e.printStackTrace();
                try { Db.conn.setAutoCommit(true); } catch (Exception ignored) {}
                send(r, 500, "text/plain", "Internal error");
            }
        }
    }

    static HttpServer start(int port) throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 50);
        s.createContext("/", Stockyard::dispatch);
        s.setExecutor(Executors.newFixedThreadPool(4));
        s.start();
        return s;
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("reset")) { Db.reset(); System.out.println("Database reset: " + Db.path()); return; }
        if (args.length > 0 && args[0].equals("selfcheck")) { System.exit(Selfcheck.run()); }
        if (!Files.exists(Path.of(Db.path()))) Db.reset(); else Db.open();
        int port = Integer.parseInt(Optional.ofNullable(System.getenv("PORT")).orElse("4501"));
        start(port);
        String bugs = String.join(",", Bugs.active());
        System.out.println("Stockyard on http://localhost:" + port + "  bugs: " + (bugs.isEmpty() ? "none" : bugs) + "  clock: " + Db.todayStr() + "  truth token: " + TRUTH_TOKEN);
    }
}
