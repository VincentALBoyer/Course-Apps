/* Purchase (procure-to-pay): RFQ → purchase order → receipt (WH/IN).
 * One open RFQ per vendor; vendor choice = cheapest valid price, ties →
 * shortest lead time. The actual arrival date depends on the vendor's
 * reliability (seeded, so the same company always behaves the same). */
import { UserError, addDays, rngFrom } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, link, nextNumber, must, activeModifiers } from "./core.js?v=dev";
import { createPicking, cancelPicking } from "./inventory.js?v=dev";
import { forecastChanged } from "./hooks.js?v=dev";

/** All vendor prices of a product with vendor KPIs columns needed to compare. */
export function vendorPricesFor(S, productId) {
  return S.all(`SELECT vp.*, p.name AS vendor_name, p.code AS vendor_code, p.reliability, p.defect_rate
    FROM vendor_price vp JOIN partner p ON p.id = vp.vendor_id WHERE vp.product_id = ? AND p.active = 1
    ORDER BY vp.price, vp.lead_time_days`, [productId]);
}

/** Price row of a given vendor for a quantity: best price with min_qty ≤ qty, else the smallest min_qty. */
export function vendorPriceFor(S, vendorId, productId, qty) {
  const rows = S.all("SELECT * FROM vendor_price WHERE vendor_id = ? AND product_id = ? ORDER BY price", [vendorId, productId]);
  return rows.find((r) => r.min_qty <= qty) || rows.sort((a, b) => a.min_qty - b.min_qty)[0] || null;
}

/**
 * Vendor choice: cheapest price among rows whose min_qty ≤ qty; tie → shortest
 * lead time. If no row accepts the quantity, take the row with the smallest
 * min_qty and order that minimum. Returns { vp, qty, reason } or null.
 */
export function chooseVendor(S, productId, qty) {
  const rows = vendorPricesFor(S, productId);
  if (!rows.length) return null;
  const valid = rows.filter((r) => r.min_qty <= qty).sort((a, b) => a.price - b.price || a.lead_time_days - b.lead_time_days);
  if (valid.length) {
    const vp = valid[0];
    const others = rows.filter((r) => r !== vp).map((r) => `${r.vendor_name} ${(r.price / 100).toFixed(2)} (min ${r.min_qty}, ${r.lead_time_days} d)`);
    return {
      vp, qty,
      reason: `Cheapest valid price for ${qty} units: ${vp.vendor_name} at ${(vp.price / 100).toFixed(2)}, ${vp.lead_time_days} days lead time` +
        (others.length ? `. Other offers: ${others.join("; ")}` : ""),
    };
  }
  const vp = rows.slice().sort((a, b) => a.min_qty - b.min_qty || a.price - b.price)[0];
  return { vp, qty: vp.min_qty, reason: `No vendor accepts ${qty} units; ${vp.vendor_name} requires a minimum of ${vp.min_qty}, so the order is raised to ${vp.min_qty}` };
}

export function findOpenRFQ(S, vendorId) {
  return S.get("SELECT * FROM purchase_order WHERE vendor_id = ? AND state = 'rfq' ORDER BY id LIMIT 1", [vendorId]);
}

export function createRFQ(S, { vendor_id, origin = "manual", lines = [] }) {
  return S.tx(() => {
    const v = must(S.get("SELECT * FROM partner WHERE id = ?", [vendor_id]), "Vendor");
    if (!v.is_vendor) throw new UserError(t("{n} is not a vendor", { n: v.name }));
    const number = nextNumber(S, "purchase_order");
    const id = S.insert("purchase_order", { number, vendor_id, state: "rfq", order_date: S.today(), origin });
    for (const l of lines) addPurchaseLine(S, id, l, { quiet: true });
    logEvent(S, { command: "createRFQ", doc_type: "purchase_order", doc_id: id, doc_number: number, message: `Request for quotation ${number} created for ${v.name} (${origin})`, tables: { write: ["purchase_order", "purchase_line"] } });
    return id;
  });
}

function editablePO(S, id) {
  const o = must(S.get("SELECT * FROM purchase_order WHERE id = ?", [id]), "Purchase order");
  if (!["rfq", "sent"].includes(o.state)) throw new UserError(t("Only RFQs can be edited. {n} is confirmed.", { n: o.number }));
  return o;
}

/** Add qty of a product to an RFQ (merges into an existing line of the same product). */
export function addPurchaseLine(S, orderId, { product_id, qty, unit_price = null }, { quiet = false } = {}) {
  return S.tx(() => {
    const o = editablePO(S, orderId);
    const p = must(S.get("SELECT * FROM product WHERE id = ?", [product_id]), "Product");
    if (!p.can_purchase) throw new UserError(t("{c} cannot be purchased (Purchase view: Can be purchased is off)", { c: p.code }));
    qty = Number(qty);
    if (!(qty > 0)) throw new UserError(t("Quantity must be greater than 0"));
    const existing = S.get("SELECT * FROM purchase_line WHERE order_id = ? AND product_id = ?", [orderId, product_id]);
    const newQty = (existing ? existing.qty : 0) + qty;
    const vp = vendorPriceFor(S, o.vendor_id, product_id, newQty);
    const list = vp ? vp.price : p.cost;
    const price = unit_price === null || unit_price === undefined ? list : Number(unit_price);
    if (!(price >= 0)) throw new UserError(t("Unit price cannot be negative"));
    let id;
    if (existing) {
      S.update("purchase_line", existing.id, { qty: newQty, unit_price: unit_price === null || unit_price === undefined ? list : price, list_price: list, lead_time_days: vp ? vp.lead_time_days : existing.lead_time_days });
      id = existing.id;
    } else {
      id = S.insert("purchase_line", { order_id: orderId, product_id, qty, unit_price: price, list_price: list, lead_time_days: vp ? vp.lead_time_days : 7, tax_pct: Number(S.setting("tax_pct", "16")) });
    }
    if (!quiet) logEvent(S, { command: "addPurchaseLine", doc_type: "purchase_order", doc_id: orderId, doc_number: o.number, message: `${o.number}: ${qty} × ${p.code} at ${(price / 100).toFixed(2)}${vp ? "" : " (no vendor price: product cost used)"}`, tables: { read: ["vendor_price"], write: ["purchase_line"] } });
    return id;
  });
}
export function updatePurchaseLine(S, lineId, changes) {
  return S.tx(() => {
    const l = must(S.get("SELECT * FROM purchase_line WHERE id = ?", [lineId]), "Line");
    const o = editablePO(S, l.order_id);
    const upd = {};
    if (changes.qty !== undefined) { if (!(Number(changes.qty) > 0)) throw new UserError(t("Quantity must be greater than 0")); upd.qty = Number(changes.qty); }
    if (changes.unit_price !== undefined) { if (!(Number(changes.unit_price) >= 0)) throw new UserError(t("Unit price cannot be negative")); upd.unit_price = Number(changes.unit_price); }
    S.update("purchase_line", lineId, upd);
    logEvent(S, { command: "updatePurchaseLine", doc_type: "purchase_order", doc_id: o.id, doc_number: o.number, message: `${o.number}: line updated`, payload: upd, tables: { write: ["purchase_line"] } });
  });
}
export function deletePurchaseLine(S, lineId) {
  return S.tx(() => {
    const l = must(S.get("SELECT * FROM purchase_line WHERE id = ?", [lineId]), "Line");
    const o = editablePO(S, l.order_id);
    S.run("DELETE FROM purchase_line WHERE id = ?", [lineId]);
    logEvent(S, { command: "deletePurchaseLine", doc_type: "purchase_order", doc_id: o.id, doc_number: o.number, message: `${o.number}: line removed`, tables: { write: ["purchase_line"] } });
  });
}

export function poDetail(S, id) {
  const o = must(S.get(`SELECT o.*, p.name AS vendor_name, p.code AS vendor_code, p.reliability FROM purchase_order o JOIN partner p ON p.id = o.vendor_id WHERE o.id = ?`, [id]), "Purchase order");
  o.lines = S.all(`SELECT l.*, p.code, p.name, p.uom, p.cost FROM purchase_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.id`, [id]).map((l) => {
    const subtotal = Math.round(l.qty * l.unit_price);
    const tax = Math.round(subtotal * l.tax_pct / 100);
    return { ...l, subtotal, tax, total: subtotal + tax };
  });
  o.amount_untaxed = o.lines.reduce((s, l) => s + l.subtotal, 0);
  o.amount_tax = o.lines.reduce((s, l) => s + l.tax, 0);
  o.amount_total = o.amount_untaxed + o.amount_tax;
  o.pickings = S.all("SELECT id, number, state, scheduled_date, arrival_date, done_date FROM picking WHERE origin_type = 'purchase_order' AND origin_id = ? ORDER BY id", [id]);
  o.bills = S.all("SELECT id, number, state, payment_state, amount_total FROM invoice WHERE origin_type = 'purchase_order' AND origin_id = ? ORDER BY id", [id]);
  const done = o.pickings.filter((k) => k.state === "done");
  o.on_time = done.length ? done.every((k) => k.done_date <= o.expected_date) : null;
  o.receipt_status = o.state !== "purchase" ? null : o.lines.every((l) => l.received_qty + l.rejected_qty >= l.qty) ? "received" : o.lines.some((l) => l.received_qty > 0) ? "partial" : "to_receive";
  o.bill_status = o.state !== "purchase" ? null : o.lines.some((l) => l.received_qty > l.billed_qty) ? "to_bill" : o.lines.some((l) => l.billed_qty > 0) ? "billed" : "nothing";
  return o;
}

export function sendRFQ(S, id) {
  return S.tx(() => {
    const o = editablePO(S, id);
    if (!S.get("SELECT 1 FROM purchase_line WHERE order_id = ?", [id])) throw new UserError(t("Add at least one product line first"));
    S.update("purchase_order", id, { state: "sent" });
    logEvent(S, { command: "sendRFQ", doc_type: "purchase_order", doc_id: id, doc_number: o.number, message: `RFQ ${o.number} sent to the vendor`, tables: { write: ["purchase_order"] } });
  });
}

/** When will the truck really come? On time with probability = vendor reliability, else late. */
function arrivalDate(S, po, vendor, expected, maxLead) {
  const rng = rngFrom(`${S.setting("seed", "")}|arrival|${po.number}`);
  const reliability = vendor.reliability ?? 0.9;
  let arrival = expected;
  if (!rng.chance(reliability)) arrival = addDays(expected, rng.int(1, Math.max(2, Math.round(maxLead * 0.5))));
  for (const m of activeModifiers(S, "vendor_delay")) {
    if (m.data.vendor_id === vendor.id) arrival = addDays(arrival, m.data.days || 0);
  }
  return arrival;
}

/** Confirm an RFQ: it becomes a purchase order; expected date = today + lead time; a receipt is created. */
export function confirmPurchaseOrder(S, id) {
  return S.tx(() => {
    const o = editablePO(S, id);
    const lines = S.all("SELECT l.*, p.track_inventory, p.code FROM purchase_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [id]);
    if (!lines.length) throw new UserError(t("Add at least one product line first"));
    const vendor = S.get("SELECT * FROM partner WHERE id = ?", [o.vendor_id]);
    const today = S.today();
    const maxLead = Math.max(...lines.map((l) => l.lead_time_days ?? 7));
    const expected = addDays(today, maxLead);
    S.update("purchase_order", id, { state: "purchase", confirmed_at: today, expected_date: expected });
    const stockLines = lines.filter((l) => l.track_inventory);
    let picking = null;
    if (stockLines.length) {
      picking = createPicking(S, {
        type: "in", partner_id: o.vendor_id, origin_type: "purchase_order", origin_id: id, scheduled_date: expected,
        arrival_date: arrivalDate(S, o, vendor, expected, maxLead),
        moves: stockLines.map((l) => ({ product_id: l.product_id, demand_qty: l.qty, purchase_line_id: l.id })),
      });
      link(S, "purchase_order", id, "picking", picking.id, "received by");
    }
    for (const l of lines.filter((x) => !x.track_inventory)) S.update("purchase_line", l.id, { received_qty: l.qty });
    logEvent(S, {
      command: "confirmPurchaseOrder", doc_type: "purchase_order", doc_id: id, doc_number: o.number,
      message: `Purchase order ${o.number} confirmed with ${vendor.name}; expected ${expected} (lead time ${maxLead} days)${picking ? `; receipt ${picking.number} created` : ""}`,
      payload: { expected_date: expected, receipt: picking?.number || null },
      tables: { read: ["purchase_line", "vendor_price"], write: ["purchase_order", "picking", "move", "doc_link"] },
    });
    forecastChanged(S, stockLines.map((l) => l.product_id));
    return { picking };
  });
}

export function cancelPurchaseOrder(S, id) {
  return S.tx(() => {
    const o = must(S.get("SELECT * FROM purchase_order WHERE id = ?", [id]), "Purchase order");
    if (o.state === "cancel") return;
    if (S.get("SELECT 1 FROM picking WHERE origin_type = 'purchase_order' AND origin_id = ? AND state = 'done'", [id])) {
      throw new UserError(t("{n} has a receipt that is already done: it cannot be cancelled", { n: o.number }));
    }
    if (S.get("SELECT 1 FROM invoice WHERE origin_type = 'purchase_order' AND origin_id = ? AND state = 'posted'", [id])) {
      throw new UserError(t("{n} has a posted bill: it cannot be cancelled", { n: o.number }));
    }
    for (const k of S.all("SELECT id FROM picking WHERE origin_type = 'purchase_order' AND origin_id = ? AND state NOT IN ('done','cancel')", [id])) cancelPicking(S, k.id, { quiet: true });
    S.update("purchase_order", id, { state: "cancel" });
    logEvent(S, { command: "cancelPurchaseOrder", doc_type: "purchase_order", doc_id: id, doc_number: o.number, message: `Purchase order ${o.number} cancelled`, tables: { write: ["purchase_order", "picking"] } });
    forecastChanged(S, []);
  });
}
