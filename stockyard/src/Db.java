// Schema, seed, query helpers and the fixed clock for Stockyard. `java ... Stockyard reset` rebuilds the database.
import java.nio.file.*;
import java.security.SecureRandom;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

final class Db {
    static final String PASSWORD = "Stockyard!2026";
    static Connection conn;

    static String path() {
        String p = System.getProperty("stockyard.db");
        if (p == null || p.isBlank()) p = System.getenv("STOCKYARD_DB");
        return p == null || p.isBlank() ? "data/stockyard.db" : p;
    }

    static LocalDate today() {
        String s = System.getProperty("stockyard.now", Optional.ofNullable(System.getenv("STOCKYARD_NOW")).orElse("2026-09-07"));
        try { return LocalDate.parse(s); } catch (Exception e) { return LocalDate.parse("2026-09-07"); }
    }

    static String todayStr() { return today().toString(); }

    static void open() throws SQLException {
        if (conn != null) conn.close();
        try { Files.createDirectories(Path.of(path()).toAbsolutePath().getParent()); } catch (Exception ignored) {}
        conn = DriverManager.getConnection("jdbc:sqlite:" + path());
        try (Statement s = conn.createStatement()) { s.execute("PRAGMA foreign_keys = ON"); }
    }

    // ------------------------------------------------------------ query helpers
    static List<Map<String, Object>> rows(String sql, Object... args) {
        try (PreparedStatement ps = conn.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) ps.setObject(i + 1, args[i]);
            try (ResultSet rs = ps.executeQuery()) {
                ResultSetMetaData md = rs.getMetaData();
                List<Map<String, Object>> out = new ArrayList<>();
                while (rs.next()) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    for (int c = 1; c <= md.getColumnCount(); c++) {
                        Object v = rs.getObject(c);
                        if (v instanceof Integer n) v = n.longValue();
                        m.put(md.getColumnLabel(c), v);
                    }
                    out.add(m);
                }
                return out;
            }
        } catch (SQLException e) {
            throw new RuntimeException(e.getMessage() + " in " + sql, e);
        }
    }

    static Map<String, Object> one(String sql, Object... args) {
        List<Map<String, Object>> r = rows(sql, args);
        return r.isEmpty() ? null : r.get(0);
    }

    static long num(String sql, Object... args) {
        Map<String, Object> r = one(sql, args);
        return r == null ? 0 : L(r.values().iterator().next());
    }

    static long exec(String sql, Object... args) {
        try (PreparedStatement ps = conn.prepareStatement(sql, Statement.RETURN_GENERATED_KEYS)) {
            for (int i = 0; i < args.length; i++) ps.setObject(i + 1, args[i]);
            ps.executeUpdate();
            try (ResultSet k = ps.getGeneratedKeys()) { return k.next() ? k.getLong(1) : 0; }
        } catch (SQLException e) {
            throw new RuntimeException(e.getMessage() + " in " + sql, e);
        }
    }

    static long L(Object v) {
        if (v == null) return 0;
        if (v instanceof Number n) return n.longValue();
        try { return Long.parseLong(v.toString().trim()); } catch (NumberFormatException e) { return 0; }
    }

    static String S(Object v) { return v == null ? "" : v.toString(); }

    // ------------------------------------------------------------ passwords
    static String hash(String pw) {
        byte[] salt = new byte[8];
        new SecureRandom().nextBytes(salt);
        return HexFormat.of().formatHex(salt) + "$" + HexFormat.of().formatHex(pbkdf2(pw, salt));
    }

    static boolean check(String stored, String pw) {
        String[] p = S(stored).split("\\$", 2);
        if (p.length != 2) return false;
        byte[] want = HexFormat.of().parseHex(p[1]);
        return java.security.MessageDigest.isEqual(pbkdf2(pw == null ? "" : pw, HexFormat.of().parseHex(p[0])), want);
    }

    static byte[] pbkdf2(String pw, byte[] salt) {
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(new PBEKeySpec(pw.toCharArray(), salt, 10000, 256)).getEncoded();
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    // ------------------------------------------------------------ schema and seed
    static final String SCHEMA = """
        DROP TABLE IF EXISTS audit; DROP TABLE IF EXISTS notifications; DROP TABLE IF EXISTS returns;
        DROP TABLE IF EXISTS adjustments; DROP TABLE IF EXISTS order_lines; DROP TABLE IF EXISTS orders;
        DROP TABLE IF EXISTS inbound_lines; DROP TABLE IF EXISTS inbound; DROP TABLE IF EXISTS stock;
        DROP TABLE IF EXISTS bins; DROP TABLE IF EXISTS products; DROP TABLE IF EXISTS users;
        CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin','manager','clerk','picker','sales')), password TEXT NOT NULL);
        CREATE TABLE products (id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL, reorder_point INTEGER NOT NULL);
        CREATE TABLE bins (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, zone TEXT NOT NULL CHECK (zone IN ('Pick','Bulk','Quarantine')));
        CREATE TABLE stock (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
          bin_id INTEGER NOT NULL REFERENCES bins(id), qty INTEGER NOT NULL, UNIQUE (product_id, bin_id));
        CREATE TABLE inbound (id INTEGER PRIMARY KEY, supplier TEXT NOT NULL, expected_on TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('Expected','Partially received','Received')));
        CREATE TABLE inbound_lines (id INTEGER PRIMARY KEY, inbound_id INTEGER NOT NULL REFERENCES inbound(id),
          product_id INTEGER NOT NULL REFERENCES products(id), qty_expected INTEGER NOT NULL, qty_received INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('New','Allocated','Shipped','Cancelled')), allocated INTEGER NOT NULL DEFAULT 0,
          created_on TEXT NOT NULL, shipped_on TEXT);
        CREATE TABLE order_lines (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
          product_id INTEGER NOT NULL REFERENCES products(id), qty INTEGER NOT NULL, qty_picked INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE adjustments (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
          bin_id INTEGER NOT NULL REFERENCES bins(id), system_qty INTEGER NOT NULL, counted_qty INTEGER NOT NULL,
          variance INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('Applied','Pending','Approved','Rejected')),
          counted_by INTEGER NOT NULL REFERENCES users(id), decided_by INTEGER REFERENCES users(id), created_on TEXT NOT NULL);
        CREATE TABLE returns (id INTEGER PRIMARY KEY, order_line_id INTEGER NOT NULL REFERENCES order_lines(id), qty INTEGER NOT NULL,
          reason TEXT NOT NULL, bin_id INTEGER NOT NULL REFERENCES bins(id),
          status TEXT NOT NULL CHECK (status IN ('Received','Restocked','Scrapped')), created_by INTEGER NOT NULL REFERENCES users(id),
          created_on TEXT NOT NULL);
        CREATE TABLE notifications (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL, created_on TEXT NOT NULL);
        CREATE TABLE audit (id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL,
          entity TEXT NOT NULL, entity_id INTEGER NOT NULL, before TEXT, after TEXT, created_on TEXT NOT NULL);
        """;

    static synchronized void reset() {
        try {
            if (conn != null) { conn.close(); conn = null; }
            Files.deleteIfExists(Path.of(path()));
            open();
            try (Statement s = conn.createStatement()) {
                for (String q : SCHEMA.split(";")) if (!q.isBlank()) s.execute(q);
            }
            conn.setAutoCommit(false);
            String[][] users = {{"ada", "Ada Admin", "admin"}, {"mona", "Mona Mills", "manager"}, {"rex", "Rex Reed", "clerk"},
                {"pia", "Pia Park", "picker"}, {"sam", "Sam Stone", "sales"}};
            for (String[] u : users) exec("INSERT INTO users (username,name,role,password) VALUES (?,?,?,?)", u[0], u[1], u[2], hash(PASSWORD));
            Object[][] products = {{"BLT-100", "Hex bolt M8 (box of 100)", 20}, {"NUT-200", "Hex nut M8 (box of 200)", 15},
                {"WSH-300", "Flat washer M8 (box of 300)", 10}, {"SCR-400", "Wood screw 4x40 (box of 200)", 25},
                {"ANC-500", "Wall anchor 8 mm (box of 50)", 30}, {"HNG-600", "Door hinge 3 inch", 40}};
            for (Object[] p : products) exec("INSERT INTO products (sku,name,reorder_point) VALUES (?,?,?)", p);
            String[][] bins = {{"A-01", "Pick"}, {"A-02", "Pick"}, {"A-03", "Pick"}, {"B-01", "Bulk"}, {"B-02", "Bulk"}, {"Q-01", "Quarantine"}};
            for (String[] b : bins) exec("INSERT INTO bins (code,zone) VALUES (?,?)", (Object[]) b);
            // product, bin, qty
            int[][] stock = {{1, 1, 30}, {1, 4, 50}, {2, 2, 12}, {2, 6, 10}, {3, 3, 10}, {4, 1, 40}, {5, 5, 100}, {5, 2, 20}, {6, 3, 60}, {6, 5, 40}};
            for (int[] s : stock) exec("INSERT INTO stock (product_id,bin_id,qty) VALUES (?,?,?)", s[0], s[1], s[2]);
            exec("INSERT INTO inbound (supplier,expected_on,status) VALUES ('Bolt Supply Co','2026-09-07','Expected'),"
                + "('Hinge House','2026-09-03','Partially received'),('Anchor Inc','2026-08-28','Received')");
            exec("INSERT INTO inbound_lines (inbound_id,product_id,qty_expected,qty_received) VALUES (1,1,40,0),(1,2,60,0),(2,6,100,60),(3,5,100,100)");
            Object[][] orders = {{"Acme Hardware", "Shipped", 1, "2026-08-31", "2026-09-01"}, {"Birch Builders", "Allocated", 1, "2026-09-04", null},
                {"Cedar Contractors", "Allocated", 1, "2026-09-04", null}, {"Delta DIY", "New", 0, "2026-09-05", null},
                {"Elm Estates", "New", 0, "2026-09-06", null}, {"Fir Fixtures", "New", 0, "2026-09-06", null},
                {"Grove Garden", "Cancelled", 0, "2026-09-02", null}, {"Acme Hardware", "Shipped", 1, "2026-08-20", "2026-08-21"}};
            for (Object[] o : orders) exec("INSERT INTO orders (customer,status,allocated,created_on,shipped_on) VALUES (?,?,?,?,?)", o);
            // order, product, qty, picked
            int[][] lines = {{1, 1, 10, 10}, {1, 2, 5, 5}, {2, 4, 30, 0}, {2, 1, 10, 10}, {3, 6, 50, 0}, {4, 6, 80, 0},
                {5, 2, 20, 0}, {6, 4, 20, 0}, {7, 5, 10, 0}, {8, 5, 20, 20}};
            for (int[] l : lines) exec("INSERT INTO order_lines (order_id,product_id,qty,qty_picked) VALUES (?,?,?,?)", l[0], l[1], l[2], l[3]);
            exec("INSERT INTO adjustments (product_id,bin_id,system_qty,counted_qty,variance,status,counted_by,created_on) VALUES (5,5,100,95,-5,'Pending',3,'2026-09-04')");
            exec("INSERT INTO adjustments (product_id,bin_id,system_qty,counted_qty,variance,status,counted_by,created_on) VALUES (2,2,13,12,-1,'Applied',3,'2026-09-03')");
            exec("INSERT INTO notifications (user_id,message,created_on) VALUES (2,'Count adjustment #1 needs approval: ANC-500 in B-02, 100 counted 95','2026-09-04')");
            conn.commit();
            conn.setAutoCommit(true);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }
}
