/* Domain plumbing used by every command: the event log (hash-chained),
 * document links (the Flow view), numbering sequences, document labels. */
import { sha256Hex, pad, UserError } from "../core/util.js?v=dev";

/** Who is acting: "user" by default; the simulator and importer set their own. */
let actor = "user";
export function withActor(S, name, fn) {
  const prev = actor;
  actor = name;
  try { return fn(); } finally { actor = prev; }
}
export const currentActor = () => actor;

/** Hash of one event row: links it to the previous event (blockchain idea). */
export function eventHash(e, prevHash) {
  return sha256Hex([prevHash || "", e.ts_virtual, e.command, e.doc_type || "", e.doc_id ?? "", e.doc_number || "", e.message, e.payload_json || ""].join("|"));
}

/**
 * Append an event. tables = { read: [...], write: [...] } shows "one
 * database, many modules": which tables this command touched.
 */
export function logEvent(S, { command, doc_type = null, doc_id = null, doc_number = null, message, payload = null, tables = null }) {
  const prev = S.get("SELECT hash FROM event_log ORDER BY id DESC LIMIT 1");
  const e = {
    ts_virtual: S.today() || "",
    ts_real: new Date().toISOString(),
    command, doc_type, doc_id, doc_number, message,
    payload_json: payload ? JSON.stringify(payload) : null,
    tables_json: tables ? JSON.stringify(tables) : null,
    actor,
  };
  e.prev_hash = prev ? prev.hash : null;
  e.hash = eventHash(e, e.prev_hash);
  return S.insert("event_log", e);
}

/** Check the hash chain; returns { ok, brokenAt } (the first bad event id). */
export function verifyChain(S) {
  const rows = S.all("SELECT * FROM event_log ORDER BY id");
  let prev = null;
  for (const r of rows) {
    if ((r.prev_hash || null) !== (prev || null) || eventHash(r, r.prev_hash) !== r.hash) return { ok: false, brokenAt: r.id, total: rows.length };
    prev = r.hash;
  }
  return { ok: true, brokenAt: null, total: rows.length };
}

export function link(S, fromType, fromId, toType, toId, relation) {
  S.run("INSERT OR IGNORE INTO doc_link(from_type, from_id, to_type, to_id, relation, created_at) VALUES (?,?,?,?,?,?)",
    [fromType, fromId, toType, toId, relation, S.today()]);
}

// ── numbering ────────────────────────────────────────────────────────────
const PREFIX = {
  sale_order: () => "S",
  purchase_order: () => "P",
  out: () => "WH/OUT/",
  in: () => "WH/IN/",
  inv_out: (y) => `INV/${y}/`,
  inv_in: (y) => `BILL/${y}/`,
  pay_in: (y) => `PCUST/${y}/`,
  pay_out: (y) => `PSUPP/${y}/`,
};
/** Next document number, e.g. S00001, WH/OUT/00003, INV/2027/00001. */
export function nextNumber(S, kind) {
  const f = PREFIX[kind];
  if (!f) throw new Error(`Unknown sequence ${kind}`);
  const year = (S.today() || "2027").slice(0, 4);
  const prefix = f(year);
  const row = S.get("SELECT next FROM sequence WHERE code = ?", [prefix]);
  const n = row ? row.next : 1;
  S.run("INSERT INTO sequence(code, next) VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET next = excluded.next", [prefix, n + 1]);
  return prefix + pad(n, 5);
}

// ── document helpers ─────────────────────────────────────────────────────
export const DOC_TABLE = {
  opportunity: "opportunity", sale_order: "sale_order", picking: "picking",
  purchase_order: "purchase_order", invoice: "invoice", payment: "payment",
  partner: "partner", product: "product",
};
/** A short label for any document ("S00001", "WH/IN/00002", an opportunity name…). */
export function docLabel(S, type, id) {
  const t = DOC_TABLE[type];
  if (!t) return `${type} #${id}`;
  const r = S.get(`SELECT * FROM ${t} WHERE id = ?`, [id]);
  if (!r) return `${type} #${id}`;
  if (type === "invoice") return r.number || (r.type === "out" ? "Draft invoice" : "Draft bill") + ` #${r.id}`;
  return r.number || r.code || r.name || `${type} #${id}`;
}
/** Scenario / challenge effects that are in force on a date (fired, not expired). */
export function activeModifiers(S, type, date = S.today()) {
  return S.all("SELECT * FROM scheduled_event WHERE type = ? AND done = 1 AND on_date <= ? ORDER BY id", [type, date])
    .map((r) => ({ ...r, data: JSON.parse(r.data_json || "{}") }))
    .filter((m) => !m.data.until || m.data.until >= date);
}

export function must(row, what) {
  if (!row) throw new UserError(`${what} not found`);
  return row;
}
