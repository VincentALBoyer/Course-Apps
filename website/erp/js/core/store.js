/* The company database: SQLite (sql.js, WebAssembly) in the browser.
 * A Store wraps one sql.js Database with small helpers, nested
 * transactions (savepoints) and a version counter the UI listens to.
 * The whole company is one SQLite file (*.eduerp). */
import { migrate } from "./schema.js?v=dev";

let sqlPromise = null;
/** Load sql.js once. `wasmUrl` points at sql-wasm.wasm. */
export function loadSQL(wasmUrl) {
  if (!sqlPromise) {
    const init = globalThis.initSqlJs;
    if (!init) throw new Error("sql.js is not loaded (shared/vendor/sql-wasm.js)");
    sqlPromise = init({ locateFile: () => wasmUrl });
  }
  return sqlPromise;
}

export class Store {
  /** @param SQL the sql.js module; @param bytes optional Uint8Array of an .eduerp file */
  constructor(SQL, bytes) {
    this.SQL = SQL;
    this.db = bytes ? new SQL.Database(bytes) : new SQL.Database();
    this.depth = 0;
    this.version = 0;
    this.listeners = new Set();
    this.pending = []; // events to notify after commit
    this._pragmas();
    if (bytes) this._checkFile();
    migrate(this);
  }

  _pragmas() { this.db.run("PRAGMA foreign_keys = ON"); }

  _checkFile() {
    let ok = false;
    try { ok = !!this.get("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='settings'"); } catch (e) { ok = false; }
    if (!ok) throw new Error("This file is not an EduERP company (no settings table).");
  }

  static clean(p) { return (p || []).map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v)); }

  all(sql, params) {
    const st = this.db.prepare(sql);
    try {
      st.bind(Store.clean(params));
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    } finally { st.free(); }
  }
  get(sql, params) { return this.all(sql, params)[0] || null; }
  val(sql, params) {
    const r = this.get(sql, params);
    return r ? Object.values(r)[0] : null;
  }
  run(sql, params) {
    this.db.run(sql, Store.clean(params));
    return this.db.getRowsModified();
  }
  insert(table, obj) {
    const keys = Object.keys(obj);
    this.db.run(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, Store.clean(keys.map((k) => obj[k])));
    return this.val("SELECT last_insert_rowid()");
  }
  update(table, id, obj, idCol = "id") {
    const keys = Object.keys(obj);
    if (!keys.length) return 0;
    return this.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${idCol} = ?`, [...keys.map((k) => obj[k]), id]);
  }

  /** Run fn in one transaction: everything or nothing (ACID). Nested calls use savepoints. */
  tx(fn) {
    const outer = this.depth === 0;
    const sp = `sp${this.depth}`;
    this.db.run(outer ? "BEGIN" : `SAVEPOINT ${sp}`);
    this.depth++;
    let result;
    try {
      result = fn();
    } catch (e) {
      this.depth--;
      if (outer) { this.db.run("ROLLBACK"); this.pending = []; }
      else { this.db.run(`ROLLBACK TO ${sp}`); this.db.run(`RELEASE ${sp}`); }
      throw e;
    }
    this.depth--;
    this.db.run(outer ? "COMMIT" : `RELEASE ${sp}`);
    if (outer) this.changed();
    return result;
  }

  /** Run fn with change notifications held back, then notify once. */
  batch(fn) {
    this.muted = (this.muted || 0) + 1;
    try { return fn(); } finally {
      this.muted--;
      if (!this.muted && this.dirty) { this.dirty = false; this.changed(); }
    }
  }

  changed() {
    if (this.muted) { this.dirty = true; return; }
    this.version++;
    for (const fn of this.listeners) { try { fn(this.version); } catch (e) { console.error(e); } }
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // settings
  setting(key, fallback = null) {
    const r = this.get("SELECT value FROM settings WHERE key = ?", [key]);
    return r ? r.value : fallback;
  }
  setSetting(key, value) {
    this.run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value === null || value === undefined ? null : String(value)]);
  }
  today() { return this.setting("virtual_date"); }

  /** Read-only SQL for the console: one statement, PRAGMA query_only, row limit. */
  query(sql, { limit = 2000 } = {}) {
    const text = String(sql).trim().replace(/;\s*$/, "");
    if (!text) return { columns: [], rows: [], truncated: false };
    if (/;\s*\S/.test(text.replace(/'[^']*'/g, "''"))) throw new Error("Run one statement at a time.");
    this.db.run("PRAGMA query_only = ON");
    try {
      const st = this.db.prepare(text);
      try {
        const columns = st.getColumnNames();
        const rows = [];
        let truncated = false;
        while (st.step()) {
          if (rows.length >= limit) { truncated = true; break; }
          rows.push(st.get());
        }
        return { columns, rows, truncated };
      } finally { st.free(); }
    } finally {
      this.db.run("PRAGMA query_only = OFF");
    }
  }

  /** The SQLite file bytes. (sql.js re-opens the DB on export, so pragmas are set again.) */
  export() {
    const bytes = this.db.export();
    this._pragmas();
    return bytes;
  }
  /** An independent in-memory copy (sandbox for the ACID demo). */
  clone() { return new Store(this.SQL, this.export()); }
  close() { this.db.close(); }
}
