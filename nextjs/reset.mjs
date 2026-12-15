// npm run reset: rebuild the database from spec/schema.sql + spec/seed.json.
import Database from 'better-sqlite3';
import fs from 'node:fs';

const spec = new URL('../spec/', import.meta.url);
const file = process.env.FLOWBED_DB || new URL('data/flowbed.db', import.meta.url).pathname;
fs.mkdirSync(new URL('data/', import.meta.url), { recursive: true });
const db = new Database(file, { timeout: 10000 });
db.exec('BEGIN IMMEDIATE;\n' + fs.readFileSync(new URL('schema.sql', spec), 'utf8'));
for (const [table, rows] of Object.entries(JSON.parse(fs.readFileSync(new URL('seed.json', spec), 'utf8')).tables)) {
  for (const row of rows) {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${cols}) VALUES (${cols.map(() => '?')})`).run(...Object.values(row));
  }
}
db.exec('COMMIT');
console.log('Database reset:', file);
