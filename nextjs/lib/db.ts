import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { SPEC, spec } from './bugs';

export const NOW = process.env.FLOWBED_NOW || '2026-01-15';
export const STAMP = NOW + 'T09:00:00Z';
const DB_PATH = process.env.FLOWBED_DB || path.join(process.cwd(), 'data', 'flowbed.db');

export class Db {
  c: Database.Database;
  constructor() {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    this.c = new Database(DB_PATH, { timeout: 10000 });
    if (!this.one("SELECT 1 AS x FROM sqlite_master WHERE name='users'")) this.reset();
  }
  all(sql: string, ...args: any[]): any[] {
    return this.c.prepare(sql).all(...args);
  }
  one(sql: string, ...args: any[]): any {
    return this.c.prepare(sql).get(...args) ?? null;
  }
  run(sql: string, ...args: any[]) {
    return this.c.prepare(sql).run(...args);
  }
  insert(table: string, values: Record<string, any>): number {
    const cols = Object.keys(values);
    const marks = cols.map(() => '?').join(',');
    return Number(this.run(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${marks})`, ...Object.values(values)).lastInsertRowid);
  }
  update(table: string, id: number, values: Record<string, any>) {
    const sets = Object.keys(values).map((k) => `${k}=?`).join(',');
    this.run(`UPDATE ${table} SET ${sets} WHERE id=?`, ...Object.values(values), id);
  }
  get(table: string, id: number): any {
    return this.one(`SELECT * FROM ${table} WHERE id=?`, id);
  }
  reset() {
    this.c.exec('BEGIN IMMEDIATE;\n' + fs.readFileSync(path.join(SPEC, 'schema.sql'), 'utf8'));
    for (const [table, rows] of Object.entries<any[]>(spec('seed.json').tables)) {
      for (const row of rows) this.insert(table, row);
    }
    this.c.exec('COMMIT');
  }
  truth(): string {
    const dump: Record<string, any[]> = {};
    for (const [table, cols] of Object.entries<string[]>(spec('truth-tables.json'))) {
      dump[table] = this.all(`SELECT ${cols.join(',')} FROM ${table} ORDER BY id`);
    }
    return JSON.stringify(dump);
  }
}

let shared: Db | null = null;
export const getDb = () => (shared ??= new Db());
