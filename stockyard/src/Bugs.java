// The ONLY place planted bugs are switched. STOCKYARD_BUGS=AL01,PK02 | all | unset (clean).
import java.nio.file.*;
import java.util.*;
import java.util.regex.*;

final class Bugs {
    static final List<String> ALL = new ArrayList<>();
    private static volatile Set<String> active = Set.of();

    static {
        try {
            Matcher m = Pattern.compile("\"id\"\\s*:\\s*\"([A-Z0-9]+)\"").matcher(Files.readString(Path.of("spec", "bugs.json")));
            while (m.find()) ALL.add(m.group(1));
        } catch (Exception e) {
            throw new RuntimeException("cannot read spec/bugs.json (run from the stockyard folder)", e);
        }
        set(System.getenv("STOCKYARD_BUGS"));
    }

    static void set(String raw) {
        Set<String> s = new LinkedHashSet<>();
        raw = raw == null ? "" : raw.trim();
        if (raw.equalsIgnoreCase("all")) s.addAll(ALL);
        else for (String p : raw.split(",")) if (ALL.contains(p.trim().toUpperCase())) s.add(p.trim().toUpperCase());
        active = s;
    }

    static List<String> active() {
        List<String> out = new ArrayList<>();
        for (String id : ALL) if (active.contains(id)) out.add(id);
        return out;
    }

    static boolean on(String id) { return active.contains(id); }
}
