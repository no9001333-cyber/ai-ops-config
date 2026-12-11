// 시험용: node:sqlite 로 D1 과 같은 모양의 객체를 만든다.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

class Stmt {
  args: unknown[] = [];
  constructor(private db: DatabaseSync, private sql: string) {}
  bind(...a: unknown[]) { const s = new Stmt(this.db, this.sql); s.args = a.map((x) => (x === undefined ? null : typeof x === "boolean" ? (x ? 1 : 0) : x instanceof ArrayBuffer ? new Uint8Array(x) : x)); return s; }
  async first<T>() { return (this.db.prepare(this.sql).get(...(this.args as any[])) as T) ?? null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...(this.args as any[])) as T[] }; }
  async run() { const r = this.db.prepare(this.sql).run(...(this.args as any[])); return { meta: { changes: Number(r.changes) } }; }
  runSync() { return this.db.prepare(this.sql).run(...(this.args as any[])); }
}

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) db.exec(readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  return {
    raw: db,
    prepare: (sql: string) => new Stmt(db, sql),
    async batch(stmts: Stmt[]) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  } as any;
}
