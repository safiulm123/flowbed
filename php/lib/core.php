<?php
// Configuration, the planted-bug switch and the database.
const ROOT = __DIR__ . '/..';
const SPEC = __DIR__ . '/../../spec';

function spec(string $file): array {
    static $cache = [];
    return $cache[$file] ??= json_decode(file_get_contents(SPEC . '/' . $file), true);
}

/** @return string[] the active bug ids, sorted */
function active_bugs(): array {
    static $active = null;
    if ($active === null) {
        $all = array_column(spec('bugs.json'), 'id');
        $raw = trim((string) getenv('FLOWBED_BUGS'));
        $wanted = array_map(fn($x) => strtoupper(trim($x)), explode(',', $raw));
        $active = strtolower($raw) === 'all' ? $all : array_values(array_intersect($all, $wanted));
        sort($active);
    }
    return $active;
}

function bug_on(string $id): bool {
    return in_array($id, active_bugs(), true);
}

function now_date(): string {
    return getenv('FLOWBED_NOW') ?: '2026-01-15';
}

function stamp(): string {
    return now_date() . 'T09:00:00Z';
}

function db_path(): string {
    return getenv('FLOWBED_DB') ?: ROOT . '/data/flowbed.db';
}

final class Db {
    public PDO $pdo;

    public function __construct() {
        if (!is_dir(dirname(db_path()))) {
            mkdir(dirname(db_path()), 0777, true);
        }
        $this->pdo = new PDO('sqlite:' . db_path(), options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 10]);
    }

    private function query(string $sql, array $args): PDOStatement {
        $st = $this->pdo->prepare($sql);
        foreach (array_values($args) as $i => $v) {
            $st->bindValue($i + 1, $v, is_int($v) ? PDO::PARAM_INT : ($v === null ? PDO::PARAM_NULL : PDO::PARAM_STR));
        }
        $st->execute();
        return $st;
    }

    public function all(string $sql, ...$args): array {
        return $this->query($sql, $args)->fetchAll(PDO::FETCH_ASSOC);
    }

    public function one(string $sql, ...$args): ?array {
        return $this->all($sql, ...$args)[0] ?? null;
    }

    public function run(string $sql, ...$args): void {
        $this->query($sql, $args);
    }

    public function insert(string $table, array $values): int {
        $cols = implode(',', array_keys($values));
        $marks = implode(',', array_fill(0, count($values), '?'));
        $this->run("INSERT INTO $table ($cols) VALUES ($marks)", ...array_values($values));
        return (int) $this->pdo->lastInsertId();
    }

    public function update(string $table, int $id, array $values): void {
        $sets = implode(',', array_map(fn($k) => "$k=?", array_keys($values)));
        $this->run("UPDATE $table SET $sets WHERE id=?", ...[...array_values($values), $id]);
    }

    public function get(string $table, int $id): ?array {
        return $this->one("SELECT * FROM $table WHERE id=?", $id);
    }
}

function reset_db(): void {
    $db = new Db();
    $db->pdo->exec('BEGIN IMMEDIATE');
    $db->pdo->exec(file_get_contents(SPEC . '/schema.sql'));
    foreach (spec('seed.json')['tables'] as $table => $rows) {
        foreach ($rows as $row) {
            $db->insert($table, $row);
        }
    }
    $db->pdo->exec('COMMIT');
}

function ensure_db(): void {
    if (!(new Db())->one("SELECT 1 AS x FROM sqlite_master WHERE name='users'")) {
        reset_db();
    }
}

function truth(Db $db): string {
    $dump = [];
    foreach (spec('truth-tables.json') as $table => $cols) {
        $dump[$table] = $db->all('SELECT ' . implode(',', $cols) . " FROM $table ORDER BY id");
    }
    return json_encode($dump, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS);
}
