// Stockyard business rules. Every planted bug is a single on("XX") check in this file.
import java.util.*;

final class Logic {
    static final int AUTO_APPLY_VARIANCE = 2;

    static final class Refused extends RuntimeException {
        final int code;
        Refused(int code, String msg) { super(msg); this.code = code; }
    }

    record User(long id, String username, String name, String role) {}

    static boolean on(String id) { return Bugs.on(id); }
    static Refused refuse(int code, String msg) { return new Refused(code, msg); }
    static long L(Object o) { return Db.L(o); }
    static String S(Object o) { return Db.S(o); }

    static String json(Map<String, Object> m) {
        StringBuilder b = new StringBuilder("{");
        for (var e : m.entrySet()) {
            if (b.length() > 1) b.append(',');
            b.append(Json.str(e.getKey())).append(':').append(Json.value(e.getValue()));
        }
        return b.append('}').toString();
    }

    static void audit(User u, String action, String entity, long id, Map<String, Object> before, Map<String, Object> after) {
        Db.exec("INSERT INTO audit (actor_id,action,entity,entity_id,before,after,created_on) VALUES (?,?,?,?,?,?,?)",
            u.id(), action, entity, id, before == null ? null : json(before), after == null ? null : json(after), Db.todayStr());
    }

    static void notifyRole(String role, String msg) {
        for (var r : Db.rows("SELECT id FROM users WHERE role=?", role)) Db.exec("INSERT INTO notifications (user_id,message,created_on) VALUES (?,?,?)", r.get("id"), msg, Db.todayStr());
    }

    static boolean is(User u, String... roles) {
        if (u.role().equals("admin")) return true;
        for (String r : roles) if (u.role().equals(r)) return true;
        return false;
    }

    static int qty(String s, String what) {
        try {
            int n = Integer.parseInt(s == null ? "" : s.trim());
            if (n > 0) return n;
        } catch (NumberFormatException ignored) {}
        throw refuse(422, what + " must be a whole number above 0");
    }

    static Map<String, Object> product(long id) {
        var p = Db.one("SELECT * FROM products WHERE id=?", id);
        if (p == null) throw refuse(422, "Choose a product");
        return p;
    }

    static Map<String, Object> bin(long id) {
        var b = Db.one("SELECT * FROM bins WHERE id=?", id);
        if (b == null) throw refuse(422, "Choose a bin");
        return b;
    }

    static long binQty(long productId, long binId) {
        return Db.num("SELECT COALESCE(SUM(qty),0) FROM stock WHERE product_id=? AND bin_id=?", productId, binId);
    }

    static void addStock(long productId, long binId, long delta) {
        if (Db.one("SELECT 1 FROM stock WHERE product_id=? AND bin_id=?", productId, binId) == null)
            Db.exec("INSERT INTO stock (product_id,bin_id,qty) VALUES (?,?,0)", productId, binId);
        Db.exec("UPDATE stock SET qty=qty+? WHERE product_id=? AND bin_id=?", delta, productId, binId);
    }

    // ------------------------------------------------------------ availability
    static long onHand(long productId) {
        String zones = on("AL01") ? "'Pick','Bulk','Quarantine'" : "'Pick','Bulk'";
        return Db.num("SELECT COALESCE(SUM(s.qty),0) FROM stock s JOIN bins b ON b.id=s.bin_id WHERE s.product_id=? AND b.zone IN (" + zones + ")", productId);
    }

    static long allocated(long productId, long excludeOrder) {
        String which = on("AL03") ? "o.allocated=1 AND o.status IN ('Allocated','Cancelled')" : "o.status='Allocated'";
        return Db.num("SELECT COALESCE(SUM(l.qty-l.qty_picked),0) FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE l.product_id=? AND o.id!=? AND " + which,
            productId, excludeOrder);
    }

    static long available(long productId) { return onHand(productId) - allocated(productId, 0); }

    static boolean needsReorder(Map<String, Object> p) {
        long avail = available(L(p.get("id")));
        long point = L(p.get("reorder_point"));
        return on("RO01") ? avail < point : avail <= point;
    }

    // ------------------------------------------------------------ receiving
    static String receive(User u, long lineId, String qtyS, long binId) {
        if (!is(u, "clerk")) throw refuse(403, "Only a warehouse clerk can receive goods");
        var line = Db.one("SELECT l.*, p.sku, i.status AS inbound_status FROM inbound_lines l JOIN products p ON p.id=l.product_id JOIN inbound i ON i.id=l.inbound_id WHERE l.id=?", lineId);
        if (line == null) throw refuse(404, "Inbound line not found");
        if (S(line.get("inbound_status")).equals("Received")) throw refuse(422, "This inbound shipment is already fully received");
        int q = qty(qtyS, "Quantity");
        var b = bin(binId);
        if (S(b.get("zone")).equals("Quarantine")) throw refuse(422, "Receive into a Pick or Bulk bin, not Quarantine");
        long remaining = L(line.get("qty_expected")) - L(line.get("qty_received"));
        if (q > remaining && !on("RC01")) throw refuse(422, "Only " + remaining + " more " + line.get("sku") + " are expected on this line");
        long inboundId = L(line.get("inbound_id"));
        Db.exec("UPDATE inbound_lines SET qty_received=qty_received+? WHERE id=?", q, lineId);
        addStock(L(line.get("product_id")), binId, q);
        String status;
        if (on("RC02")) status = Db.num("SELECT COUNT(*) FROM inbound_lines WHERE inbound_id=? AND qty_received>=qty_expected", inboundId) > 0 ? "Received" : "Partially received";
        else status = Db.num("SELECT COUNT(*) FROM inbound_lines WHERE inbound_id=? AND qty_received<qty_expected", inboundId) == 0 ? "Received" : "Partially received";
        String before = S(Db.one("SELECT status FROM inbound WHERE id=?", inboundId).get("status"));
        Db.exec("UPDATE inbound SET status=? WHERE id=?", status, inboundId);
        audit(u, "receive", "inbound", inboundId, Map.of("status", before), Map.of("status", status, "sku", line.get("sku"), "qty", q, "bin", b.get("code")));
        return "Received " + q + " " + line.get("sku") + " into " + b.get("code") + ". Inbound #" + inboundId + " is " + status;
    }

    // ------------------------------------------------------------ orders
    static long createOrder(User u, String customer, List<long[]> lines) {
        if (!is(u, "sales")) throw refuse(403, "Only sales can create orders");
        if (customer == null || customer.isBlank()) throw refuse(422, "Customer is required");
        if (lines.isEmpty()) throw refuse(422, "Add at least one line with a product and a quantity");
        long id = Db.exec("INSERT INTO orders (customer,status,allocated,created_on) VALUES (?,'New',0,?)", customer.trim(), Db.todayStr());
        for (long[] l : lines) {
            product(l[0]);
            Db.exec("INSERT INTO order_lines (order_id,product_id,qty) VALUES (?,?,?)", id, l[0], l[1]);
        }
        audit(u, "create order", "order", id, null, Map.of("status", "New", "customer", customer.trim()));
        return id;
    }

    static Map<String, Object> order(long id) {
        var o = Db.one("SELECT * FROM orders WHERE id=?", id);
        if (o == null) throw refuse(404, "Order not found");
        return o;
    }

    static List<Map<String, Object>> lines(long orderId) {
        return Db.rows("SELECT l.*, p.sku, p.name FROM order_lines l JOIN products p ON p.id=l.product_id WHERE l.order_id=? ORDER BY l.id", orderId);
    }

    static String allocate(User u, long id) {
        if (!is(u, "sales", "manager")) throw refuse(403, "Only sales or a manager can allocate orders");
        var o = order(id);
        if (!S(o.get("status")).equals("New")) throw refuse(422, "Only New orders can be allocated (this one is " + o.get("status") + ")");
        Map<Long, Long> need = new LinkedHashMap<>();
        Map<Long, String> sku = new HashMap<>();
        for (var l : lines(id)) {
            need.merge(L(l.get("product_id")), L(l.get("qty")), Long::sum);
            sku.put(L(l.get("product_id")), S(l.get("sku")));
        }
        List<String> short_ = new ArrayList<>();
        for (var e : need.entrySet()) {
            long avail = on("AL02") ? onHand(e.getKey()) : onHand(e.getKey()) - allocated(e.getKey(), id);
            if (e.getValue() > avail) short_.add(sku.get(e.getKey()) + " needs " + e.getValue() + ", available " + avail);
        }
        if (!short_.isEmpty()) throw refuse(422, "Short: " + String.join("; ", short_));
        Db.exec("UPDATE orders SET status='Allocated', allocated=1 WHERE id=?", id);
        audit(u, "allocate", "order", id, Map.of("status", "New"), Map.of("status", "Allocated"));
        notifyRole("picker", "Order #" + id + " for " + o.get("customer") + " is ready to pick");
        return "Order #" + id + " allocated";
    }

    static String cancelOrder(User u, long id) {
        if (!is(u, "sales", "manager")) throw refuse(403, "Only sales or a manager can cancel orders");
        var o = order(id);
        String st = S(o.get("status"));
        if (!st.equals("New") && !st.equals("Allocated")) throw refuse(422, "Only New or Allocated orders can be cancelled (this one is " + st + ")");
        if (Db.num("SELECT COALESCE(SUM(qty_picked),0) FROM order_lines WHERE order_id=?", id) > 0)
            throw refuse(422, "Goods have already been picked for this order. Put them back before cancelling");
        Db.exec("UPDATE orders SET status='Cancelled' WHERE id=?", id);
        audit(u, "cancel order", "order", id, Map.of("status", st), Map.of("status", "Cancelled"));
        return "Order #" + id + " cancelled";
    }

    static String pick(User u, long lineId, long binId, String qtyS) {
        if (!is(u, "picker")) throw refuse(403, "Only a picker can pick orders");
        var l = Db.one("SELECT l.*, p.sku, o.status AS order_status FROM order_lines l JOIN products p ON p.id=l.product_id JOIN orders o ON o.id=l.order_id WHERE l.id=?", lineId);
        if (l == null) throw refuse(404, "Order line not found");
        if (!S(l.get("order_status")).equals("Allocated")) throw refuse(422, "Only Allocated orders can be picked (this one is " + l.get("order_status") + ")");
        int q = qty(qtyS, "Quantity");
        var b = bin(binId);
        if (S(b.get("zone")).equals("Quarantine")) throw refuse(422, "Quarantined goods cannot be picked");
        long remaining = L(l.get("qty")) - L(l.get("qty_picked"));
        if (q > remaining && !on("PK01")) throw refuse(422, "Only " + remaining + " more " + l.get("sku") + " are needed on this line");
        long inBin = binQty(L(l.get("product_id")), binId);
        if (q > inBin) throw refuse(422, b.get("code") + " holds only " + inBin + " " + l.get("sku"));
        Db.exec("UPDATE order_lines SET qty_picked=qty_picked+? WHERE id=?", q, lineId);
        addStock(L(l.get("product_id")), binId, -q);
        audit(u, "pick", "order", L(l.get("order_id")), Map.of("picked", L(l.get("qty_picked"))), Map.of("sku", l.get("sku"), "picked", L(l.get("qty_picked")) + q, "bin", b.get("code")));
        return "Picked " + q + " " + l.get("sku") + " from " + b.get("code");
    }

    static boolean fullyPicked(long orderId) {
        return Db.num("SELECT COUNT(*) FROM order_lines WHERE order_id=? AND qty_picked<qty", orderId) == 0;
    }

    static String ship(User u, long id) {
        if (!is(u, "picker")) throw refuse(403, "Only a picker can ship orders");
        var o = order(id);
        if (!S(o.get("status")).equals("Allocated")) throw refuse(422, "Only Allocated orders can be shipped (this one is " + o.get("status") + ")");
        if (!fullyPicked(id)) {
            boolean any = Db.num("SELECT COALESCE(SUM(qty_picked),0) FROM order_lines WHERE order_id=?", id) > 0;
            if (!(on("PK02") && any)) {
                List<String> open = new ArrayList<>();
                for (var l : lines(id)) if (L(l.get("qty_picked")) < L(l.get("qty"))) open.add(l.get("sku") + " " + l.get("qty_picked") + " of " + l.get("qty"));
                throw refuse(422, "Not every line is picked: " + String.join(", ", open));
            }
        }
        Db.exec("UPDATE orders SET status='Shipped', shipped_on=? WHERE id=?", Db.todayStr(), id);
        audit(u, "ship", "order", id, Map.of("status", "Allocated"), Map.of("status", "Shipped"));
        notifyRole("sales", "Order #" + id + " for " + o.get("customer") + " has shipped");
        return "Order #" + id + " shipped";
    }

    // ------------------------------------------------------------ inventory
    static String transfer(User u, long productId, long fromId, long toId, String qtyS) {
        if (!is(u, "clerk")) throw refuse(403, "Only a warehouse clerk can move stock");
        var p = product(productId);
        var from = bin(fromId);
        var to = bin(toId);
        if (fromId == toId) throw refuse(422, "Choose two different bins");
        if (S(from.get("zone")).equals("Quarantine") || S(to.get("zone")).equals("Quarantine"))
            throw refuse(422, "Quarantine stock is moved by a manager's return decision, not by transfer");
        int q = qty(qtyS, "Quantity");
        long inBin = binQty(productId, fromId);
        if (q > inBin && !on("TR01")) throw refuse(422, from.get("code") + " holds only " + inBin + " " + p.get("sku"));
        addStock(productId, fromId, -q);
        addStock(productId, toId, q);
        audit(u, "transfer", "product", productId, Map.of("from", from.get("code"), "from_qty", inBin), Map.of("to", to.get("code"), "qty", q));
        return "Moved " + q + " " + p.get("sku") + " from " + from.get("code") + " to " + to.get("code");
    }

    static String count(User u, long productId, long binId, String countedS) {
        if (!is(u, "clerk")) throw refuse(403, "Only a warehouse clerk can record counts");
        var p = product(productId);
        var b = bin(binId);
        int counted;
        try { counted = Integer.parseInt(countedS == null ? "" : countedS.trim()); } catch (NumberFormatException e) { counted = -1; }
        if (counted < 0) throw refuse(422, "Counted quantity must be a whole number, 0 or more");
        long system = binQty(productId, binId);
        long variance = counted - system;
        if (variance == 0) return "Count matches: " + system + " " + p.get("sku") + " in " + b.get("code");
        boolean auto = on("CC01") ? variance <= AUTO_APPLY_VARIANCE : Math.abs(variance) <= AUTO_APPLY_VARIANCE;
        String status = auto ? "Applied" : "Pending";
        long id = Db.exec("INSERT INTO adjustments (product_id,bin_id,system_qty,counted_qty,variance,status,counted_by,created_on) VALUES (?,?,?,?,?,?,?,?)",
            productId, binId, system, counted, variance, status, u.id(), Db.todayStr());
        if (auto) addStock(productId, binId, variance);
        else notifyRole("manager", "Count adjustment #" + id + " needs approval: " + p.get("sku") + " in " + b.get("code") + ", " + system + " counted " + counted);
        audit(u, "count", "adjustment", id, Map.of("qty", system), Map.of("counted", counted, "status", status));
        return auto ? "Variance " + signed(variance) + " applied: " + b.get("code") + " now holds " + counted + " " + p.get("sku")
                    : "Variance " + signed(variance) + " sent for manager approval";
    }

    static String signed(long v) { return v > 0 ? "+" + v : String.valueOf(v); }

    static String decideAdjustment(User u, long id, boolean approve) {
        var a = Db.one("SELECT a.*, p.sku, b.code FROM adjustments a JOIN products p ON p.id=a.product_id JOIN bins b ON b.id=a.bin_id WHERE a.id=?", id);
        if (a == null) throw refuse(404, "Adjustment not found");
        boolean counter = on("CC02") && u.role().equals("clerk") && L(a.get("counted_by")) == u.id();
        if (!is(u, "manager") && !counter) throw refuse(403, "Only a manager can approve or reject adjustments");
        if (!S(a.get("status")).equals("Pending")) throw refuse(422, "This adjustment is already " + a.get("status"));
        String status = approve ? "Approved" : "Rejected";
        if (approve) {
            long now = binQty(L(a.get("product_id")), L(a.get("bin_id")));
            addStock(L(a.get("product_id")), L(a.get("bin_id")), Math.max(L(a.get("variance")), -now));
        }
        Db.exec("UPDATE adjustments SET status=?, decided_by=? WHERE id=?", status, u.id(), id);
        audit(u, approve ? "approve adjustment" : "reject adjustment", "adjustment", id, Map.of("status", "Pending"), Map.of("status", status));
        return "Adjustment #" + id + " " + status.toLowerCase() + " (" + a.get("sku") + " in " + a.get("code") + ", variance " + signed(L(a.get("variance"))) + ")";
    }

    // ------------------------------------------------------------ returns
    static long quarantineBin() { return Db.num("SELECT id FROM bins WHERE zone='Quarantine' ORDER BY code LIMIT 1"); }

    static String createReturn(User u, long lineId, String qtyS, String reason) {
        if (!is(u, "sales")) throw refuse(403, "Only sales can create returns");
        var l = Db.one("SELECT l.*, p.sku, o.status AS order_status FROM order_lines l JOIN products p ON p.id=l.product_id JOIN orders o ON o.id=l.order_id WHERE l.id=?", lineId);
        if (l == null) throw refuse(404, "Order line not found");
        if (!S(l.get("order_status")).equals("Shipped")) throw refuse(422, "Only shipped orders can have returns");
        int q = qty(qtyS, "Quantity");
        if (reason == null || reason.isBlank()) throw refuse(422, "Reason is required");
        long returned = Db.num("SELECT COALESCE(SUM(qty),0) FROM returns WHERE order_line_id=?", lineId);
        long max = L(l.get("qty_picked")) - returned;
        if (q > max && !on("RT01")) throw refuse(422, "At most " + max + " " + l.get("sku") + " can be returned");
        long binId = on("RT02") ? Db.num("SELECT id FROM bins WHERE code='A-01'") : quarantineBin();
        addStock(L(l.get("product_id")), binId, q);
        long id = Db.exec("INSERT INTO returns (order_line_id,qty,reason,bin_id,status,created_by,created_on) VALUES (?,?,?,?,'Received',?,?)",
            lineId, q, reason.trim(), binId, u.id(), Db.todayStr());
        audit(u, "create return", "return", id, null, Map.of("sku", l.get("sku"), "qty", q, "status", "Received"));
        notifyRole("manager", "Return #" + id + " of " + q + " " + l.get("sku") + " is waiting for a decision");
        return "Return #" + id + " recorded: " + q + " " + l.get("sku") + " received into " + S(Db.one("SELECT code FROM bins WHERE id=?", binId).get("code"));
    }

    static String decideReturn(User u, long id, boolean restock, long toBin) {
        if (!is(u, "manager")) throw refuse(403, "Only a manager can decide returns");
        var r = Db.one("SELECT r.*, l.product_id, p.sku, b.code FROM returns r JOIN order_lines l ON l.id=r.order_line_id JOIN products p ON p.id=l.product_id JOIN bins b ON b.id=r.bin_id WHERE r.id=?", id);
        if (r == null) throw refuse(404, "Return not found");
        if (!S(r.get("status")).equals("Received")) throw refuse(422, "This return is already " + r.get("status"));
        long pid = L(r.get("product_id"));
        long from = L(r.get("bin_id"));
        long q = L(r.get("qty"));
        if (binQty(pid, from) < q) throw refuse(422, r.get("code") + " holds only " + binQty(pid, from) + " " + r.get("sku"));
        String status;
        if (restock) {
            var b = bin(toBin);
            if (S(b.get("zone")).equals("Quarantine")) throw refuse(422, "Restock into a Pick or Bulk bin");
            addStock(pid, from, -q);
            addStock(pid, toBin, q);
            status = "Restocked";
        } else {
            addStock(pid, from, -q);
            status = "Scrapped";
        }
        Db.exec("UPDATE returns SET status=? WHERE id=?", status, id);
        audit(u, restock ? "restock return" : "scrap return", "return", id, Map.of("status", "Received"), Map.of("status", status));
        return "Return #" + id + " " + status.toLowerCase();
    }
}
