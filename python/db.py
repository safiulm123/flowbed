import json, os, pathlib, sqlite3

HERE = pathlib.Path(__file__).parent
SPEC = HERE.parent / "spec"
PATH = os.environ.get("FLOWBED_DB") or str(HERE / "data/flowbed.db")
NOW = os.environ.get("FLOWBED_NOW") or "2026-01-15"
STAMP = NOW + "T09:00:00Z"
TABLES = json.loads((SPEC / "truth-tables.json").read_text())

class Db:
    def __init__(self):
        pathlib.Path(PATH).parent.mkdir(parents=True, exist_ok=True)
        self.c = sqlite3.connect(PATH, timeout=10, isolation_level=None)
        self.c.row_factory = sqlite3.Row
    def all(self, sql, *args):
        return [dict(r) for r in self.c.execute(sql, args)]
    def one(self, sql, *args):
        rows = self.all(sql, *args)
        return rows[0] if rows else None
    def run(self, sql, *args):
        return self.c.execute(sql, args).lastrowid
    def insert(self, table, **values):
        cols = ",".join(values)
        return self.run(f"INSERT INTO {table} ({cols}) VALUES ({','.join('?' * len(values))})", *values.values())
    def update(self, table, row_id, **values):
        sets = ",".join(f"{k}=?" for k in values)
        self.run(f"UPDATE {table} SET {sets} WHERE id=?", *values.values(), row_id)
    def get(self, table, row_id):
        return self.one(f"SELECT * FROM {table} WHERE id=?", row_id)
    def close(self):
        self.c.close()

def reset():
    db = Db()
    seed = json.loads((SPEC / "seed.json").read_text())
    db.c.executescript("BEGIN IMMEDIATE;\n" + (SPEC / "schema.sql").read_text())
    for table, rows in seed["tables"].items():
        for row in rows:
            db.insert(table, **row)
    db.run("COMMIT")
    db.close()

def ensure():
    db = Db()
    found = db.one("SELECT 1 AS x FROM sqlite_master WHERE name='users'")
    db.close()
    if not found:
        reset()

def truth(db):
    dump = {t: db.all(f"SELECT {','.join(cols)} FROM {t} ORDER BY id") for t, cols in TABLES.items()}
    return json.dumps(dump, separators=(",", ":"), ensure_ascii=False)

if __name__ == "__main__":
    reset()
    print("Database reset:", PATH)
