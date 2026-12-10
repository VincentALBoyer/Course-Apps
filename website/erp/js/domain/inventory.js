/* Inventory: one warehouse (WH/Stock). On hand, reservation (FIFO by
 * scheduled date), forecast, deliveries (WH/OUT) and receipts (WH/IN),
 * validation with backorders and quality rejection at goods receipt. */
import { UserError, addDays, diffDays } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, link, nextNumber, must } from "./core.js?v=dev";
import { forecastChanged, orderDelivered } from "./hooks.js?v=dev";

const OPEN_OUT = `SELECT COALESCE(SUM(m.demand_qty - m.done_qty), 0) FROM move m JOIN picking k ON k.id = m.picking_id
  WHERE m.product_id = ? AND m.state = 'open' AND k.type = 'out' AND k.state NOT IN ('done','cancel')`;
const OPEN_IN = `SELECT COALESCE(SUM(m.demand_qty - m.done_qty), 0) FROM move m JOIN picking k ON k.id = m.picking_id
  WHERE m.product_id = ? AND m.state = 'open' AND k.type = 'in' AND k.state NOT IN ('done','cancel')`;
const RESERVED = `SELECT COALESCE(SUM(m.reserved_qty), 0) FROM move m JOIN picking k ON k.id = m.picking_id
  WHERE m.product_id = ? AND m.state = 'open' AND k.type = 'out' AND k.state NOT IN ('done','cancel')`;

export const onHand = (S, pid) => S.val("SELECT COALESCE(on_hand, 0) FROM stock_quant WHERE product_id = ?", [pid]) || 0;
export const reservedQty = (S, pid) => S.val(RESERVED, [pid]) || 0;
export const freeQty = (S, pid) => onHand(S, pid) - reservedQty(S, pid);
export const incomingQty = (S, pid) => S.val(OPEN_IN, [pid]) || 0;
export const outgoingQty = (S, pid) => S.val(OPEN_OUT, [pid]) || 0;
/** Forecast = on hand + incoming (open receipts) − outgoing (open deliveries). */
export const forecastQty = (S, pid) => onHand(S, pid) + incomingQty(S, pid) - outgoingQty(S, pid);
/** Quantities on RFQs not yet confirmed (counted by replenishment as "in progress"). */
export const rfqQty = (S, pid) =>
  S.val(`SELECT COALESCE(SUM(l.qty), 0) FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id
         WHERE l.product_id = ? AND o.state IN ('rfq','sent')`, [pid]) || 0;

/** One row per product with all stock figures (Inventory → Products). */
export function stockOverview(S) {
  return S.all(`
    SELECT p.id, p.code, p.name, p.category, p.uom, p.cost, p.sale_price, p.track_inventory, p.active,
      COALESCE(q.on_hand, 0) AS on_hand, q.counted,
      (${RESERVED.replace("?", "p.id")}) AS reserved,
      (${OPEN_IN.replace("?", "p.id")}) AS incoming,
      (${OPEN_OUT.replace("?", "p.id")}) AS outgoing,
      r.min_qty, r.max_qty, r.auto
    FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id LEFT JOIN reorder_rule r ON r.product_id = p.id
    ORDER BY p.code`).map((r) => ({
      ...r,
      free: r.on_hand - r.reserved,
      forecast: r.on_hand + r.incoming - r.outgoing,
      value: Math.round(r.on_hand * r.cost),
    }));
}

/** Product stock history (moves done) for the product form. */
export function productMoves(S, pid) {
  return S.all(`SELECT k.number, k.type, k.done_date, m.done_qty, m.rejected_qty, p.name AS partner
    FROM move m JOIN picking k ON k.id = m.picking_id LEFT JOIN partner p ON p.id = k.partner_id
    WHERE m.product_id = ? AND m.state = 'done' AND m.done_qty > 0 ORDER BY k.done_date, k.id`, [pid]);
}

// ── pickings ─────────────────────────────────────────────────────────────
export function createPicking(S, { type, partner_id, origin_type, origin_id, scheduled_date, arrival_date = null, backorder_of = null, moves }) {
  const number = nextNumber(S, type);
  const id = S.insert("picking", {
    number, type, partner_id, origin_type, origin_id,
    state: type === "in" ? "ready" : "waiting",
    scheduled_date, arrival_date, backorder_of,
  });
  for (const m of moves) {
    S.insert("move", {
      picking_id: id, product_id: m.product_id, demand_qty: m.demand_qty,
      sale_line_id: m.sale_line_id || null, purchase_line_id: m.purchase_line_id || null,
    });
  }
  if (type === "out") for (const pid of new Set(moves.map((m) => m.product_id))) reserveProduct(S, pid);
  return { id, number };
}

/** Recompute the state of a delivery from its moves' reservation. */
export function updatePickingState(S, pickingId) {
  const k = S.get("SELECT * FROM picking WHERE id = ?", [pickingId]);
  if (!k || k.state === "done" || k.state === "cancel" || k.type !== "out") return;
  const r = S.get("SELECT SUM(reserved_qty) AS res, SUM(demand_qty) AS dem FROM move WHERE picking_id = ? AND state = 'open'", [pickingId]);
  const state = r.res > 0 ? "ready" : "waiting";
  if (state !== k.state) S.update("picking", pickingId, { state });
}

/** Reserve free stock for open deliveries of a product, oldest scheduled first (FIFO). */
export function reserveProduct(S, pid) {
  const moves = S.all(`SELECT m.* FROM move m JOIN picking k ON k.id = m.picking_id
    WHERE m.product_id = ? AND m.state = 'open' AND k.type = 'out' AND k.state NOT IN ('done','cancel')
    ORDER BY k.scheduled_date, k.id, m.id`, [pid]);
  let free = onHand(S, pid) - moves.reduce((s, m) => s + m.reserved_qty, 0);
  const touched = new Set();
  for (const m of moves) {
    if (free <= 0) break;
    const want = m.demand_qty - m.reserved_qty;
    if (want <= 0) continue;
    const take = Math.min(want, free);
    S.update("move", m.id, { reserved_qty: m.reserved_qty + take });
    free -= take;
    touched.add(m.picking_id);
  }
  for (const k of new Set(moves.map((m) => m.picking_id))) updatePickingState(S, k);
  return touched.size;
}

export function pickingDetail(S, id) {
  const k = must(S.get(`SELECT k.*, p.name AS partner_name, p.code AS partner_code FROM picking k LEFT JOIN partner p ON p.id = k.partner_id WHERE k.id = ?`, [id]), "Transfer");
  k.moves = S.all(`SELECT m.*, p.code, p.name, p.uom, COALESCE(q.on_hand, 0) AS on_hand FROM move m JOIN product p ON p.id = m.product_id
    LEFT JOIN stock_quant q ON q.product_id = m.product_id WHERE m.picking_id = ? ORDER BY m.id`, [id]);
  k.origin_number = k.origin_type === "sale_order" ? S.val("SELECT number FROM sale_order WHERE id = ?", [k.origin_id])
    : k.origin_type === "purchase_order" ? S.val("SELECT number FROM purchase_order WHERE id = ?", [k.origin_id]) : null;
  const done = k.moves.reduce((s, m) => s + (k.state === "done" ? m.done_qty : m.reserved_qty), 0);
  k.total_demand = k.moves.reduce((s, m) => s + m.demand_qty, 0);
  k.total_ready = done;
  if (k.type === "in") {
    k.arrived = !k.arrival_date || S.today() >= k.arrival_date;
    k.on_time = k.state === "done" ? k.done_date <= k.scheduled_date : null;
  } else {
    k.late = k.state !== "done" && k.state !== "cancel" && S.today() > k.scheduled_date;
  }
  return k;
}

/** Would validating leave something undone? (→ ask: create a backorder?) */
export function needsBackorder(S, id, { done = {}, rejected = {} } = {}) {
  const k = pickingDetail(S, id);
  return k.moves.some((m) => m.state === "open" && qtyDone(k, m, done) < m.demand_qty);
}
function qtyDone(k, m, done) {
  if (done[m.id] !== undefined && done[m.id] !== null && done[m.id] !== "") return Number(done[m.id]);
  return k.type === "out" ? m.reserved_qty : m.demand_qty;
}

/**
 * Validate a delivery or receipt.
 * opts.done      {moveId: qty}  default: reserved (OUT) or demand (IN)
 * opts.rejected  {moveId: qty}  IN only: units rejected at quality inspection
 * opts.backorder true (default) = create a backorder for what is left; false = cancel the rest
 */
export function validatePicking(S, id, opts = {}) {
  const { done = {}, rejected = {}, backorder = true } = opts;
  return S.tx(() => {
    const k = pickingDetail(S, id);
    if (k.state === "done") throw new UserError(t("{n} is already done", { n: k.number }));
    if (k.state === "cancel") throw new UserError(t("{n} is cancelled", { n: k.number }));
    const today = S.today();
    if (k.type === "in" && k.arrival_date && today < k.arrival_date) {
      throw new UserError(t("The goods for {n} have not arrived yet (expected truck: {d}). Advance the clock to receive them.", { n: k.number, d: k.arrival_date }));
    }
    const moves = k.moves.filter((m) => m.state === "open");
    const plan = moves.map((m) => {
      const d = qtyDone(k, m, done);
      const rej = k.type === "in" ? Number(rejected[m.id] || 0) : 0;
      if (!(d >= 0)) throw new UserError(t("Quantity done must be ≥ 0"));
      if (k.type === "out" && d > m.reserved_qty + 1e-9) throw new UserError(t("Cannot deliver {q} {p}: only {r} reserved", { q: d, p: m.code, r: m.reserved_qty }));
      if (rej < 0 || rej > d) throw new UserError(t("Rejected quantity must be between 0 and the quantity received"));
      return { m, d, rej };
    });
    if (plan.every((x) => x.d === 0)) {
      throw new UserError(k.type === "out"
        ? t("Nothing to deliver: no quantity is reserved for {n}. Receive stock first (check Replenishment).", { n: k.number })
        : t("Enter the quantity received"));
    }
    const touchedProducts = new Set();
    const leftovers = [];
    for (const { m, d, rej } of plan) {
      touchedProducts.add(m.product_id);
      if (k.type === "out") {
        S.run("UPDATE stock_quant SET on_hand = on_hand - ? WHERE product_id = ?", [d, m.product_id]);
        if (m.sale_line_id) S.run("UPDATE sale_line SET delivered_qty = delivered_qty + ? WHERE id = ?", [d, m.sale_line_id]);
        S.update("move", m.id, { done_qty: d, reserved_qty: 0, state: "done" });
      } else {
        const accepted = d - rej;
        S.run("INSERT INTO stock_quant(product_id, on_hand) VALUES (?, ?) ON CONFLICT(product_id) DO UPDATE SET on_hand = on_hand + excluded.on_hand", [m.product_id, accepted]);
        if (m.purchase_line_id) S.run("UPDATE purchase_line SET received_qty = received_qty + ?, rejected_qty = rejected_qty + ? WHERE id = ?", [accepted, rej, m.purchase_line_id]);
        S.update("move", m.id, { done_qty: d, rejected_qty: rej, state: "done" });
      }
      if (d < m.demand_qty) leftovers.push({ product_id: m.product_id, demand_qty: m.demand_qty - d, sale_line_id: m.sale_line_id, purchase_line_id: m.purchase_line_id });
    }
    S.update("picking", id, { state: "done", done_date: today });
    let bo = null;
    if (leftovers.length && backorder) {
      bo = createPicking(S, {
        type: k.type, partner_id: k.partner_id, origin_type: k.origin_type, origin_id: k.origin_id,
        scheduled_date: k.scheduled_date, arrival_date: k.type === "in" ? addDays(today, 3) : null, backorder_of: id, moves: leftovers,
      });
      link(S, "picking", id, "picking", bo.id, "backorder");
      if (k.origin_type) link(S, k.origin_type, k.origin_id, "picking", bo.id, k.type === "out" ? "delivered by" : "received by");
    }
    const qtyTxt = plan.map(({ m, d, rej }) => `${d}${rej ? ` (−${rej} rejected)` : ""} × ${m.code}`).join(", ");
    let msg;
    if (k.type === "out") {
      msg = `Delivery ${k.number} validated: ${qtyTxt} shipped to ${k.partner_name}`;
    } else {
      const late = diffDays(k.scheduled_date, today);
      msg = `Receipt ${k.number} validated: ${qtyTxt} received from ${k.partner_name} — ${late <= 0 ? "on time" : `${late} day(s) late`}`;
    }
    if (bo) msg += `; backorder ${bo.number} created for the rest`;
    else if (leftovers.length) msg += "; remaining quantity cancelled (no backorder)";
    logEvent(S, {
      command: k.type === "out" ? "validateDelivery" : "validateReceipt",
      doc_type: "picking", doc_id: id, doc_number: k.number, message: msg,
      payload: { lines: plan.map(({ m, d, rej }) => ({ product: m.code, demand: m.demand_qty, done: d, rejected: rej })), backorder: bo?.number || null, on_time: k.type === "in" ? today <= k.scheduled_date : today <= k.scheduled_date },
      tables: { read: ["picking", "move"], write: ["stock_quant", "move", "picking", k.type === "out" ? "sale_line" : "purchase_line"] },
    });
    // Receipts free up stock for waiting deliveries.
    for (const pid of touchedProducts) reserveProduct(S, pid);
    forecastChanged(S, [...touchedProducts]);
    if (k.type === "out" && k.origin_type === "sale_order") {
      const open = S.val("SELECT COUNT(*) FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND type = 'out' AND state NOT IN ('done','cancel')", [k.origin_id]);
      if (!open) orderDelivered(S, k.origin_id);
    }
    return { backorder: bo };
  });
}

export function cancelPicking(S, id, { quiet = false } = {}) {
  return S.tx(() => {
    const k = must(S.get("SELECT * FROM picking WHERE id = ?", [id]), "Transfer");
    if (k.state === "done") throw new UserError(t("{n} is already done and cannot be cancelled", { n: k.number }));
    if (k.state === "cancel") return;
    const pids = S.all("SELECT DISTINCT product_id FROM move WHERE picking_id = ?", [id]).map((r) => r.product_id);
    S.run("UPDATE move SET state = 'cancel', reserved_qty = 0 WHERE picking_id = ? AND state = 'open'", [id]);
    S.update("picking", id, { state: "cancel" });
    if (!quiet) logEvent(S, { command: "cancelTransfer", doc_type: "picking", doc_id: id, doc_number: k.number, message: `Transfer ${k.number} cancelled`, tables: { write: ["picking", "move"] } });
    for (const pid of pids) reserveProduct(S, pid);
    forecastChanged(S, pids);
  });
}

/** Daily stock snapshot (for average inventory / DIO and stockout days). */
export function takeSnapshot(S, date = S.today()) {
  S.run(`INSERT OR REPLACE INTO stock_snapshot(date, product_id, on_hand, value)
    SELECT ?, p.id, COALESCE(q.on_hand, 0), CAST(ROUND(COALESCE(q.on_hand, 0) * p.cost) AS INTEGER)
    FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id WHERE p.track_inventory = 1`, [date]);
}
