/* Sales: quotation → sales order → delivery. Totals with 16 % IVA,
 * margin, per-line availability, confirmation creates the WH/OUT delivery
 * and reserves stock. */
import { UserError, addDays } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, link, nextNumber, must } from "./core.js?v=dev";
import { createPicking, freeQty, forecastQty, cancelPicking } from "./inventory.js?v=dev";
import { forecastChanged } from "./hooks.js?v=dev";

export function createQuotation(S, { partner_id, opportunity_id = null, lines = [], origin = "manual", order_date = null }) {
  return S.tx(() => {
    const partner = must(S.get("SELECT * FROM partner WHERE id = ?", [partner_id]), "Customer");
    if (!partner.is_customer) throw new UserError(t("{n} is not a customer", { n: partner.name }));
    const date = order_date || S.today();
    const number = nextNumber(S, "sale_order");
    const id = S.insert("sale_order", {
      number, partner_id, opportunity_id, state: "quotation", order_date: date,
      commitment_date: addDays(date, Number(S.setting("promise_days", "3"))),
      payment_term_id: partner.customer_term_id, origin,
    });
    for (const l of lines) addSaleLine(S, id, l, { quiet: true });
    if (opportunity_id) link(S, "opportunity", opportunity_id, "sale_order", id, "quoted in");
    logEvent(S, {
      command: "createQuotation", doc_type: "sale_order", doc_id: id, doc_number: number,
      message: `Quotation ${number} created for ${partner.name}${opportunity_id ? " from an opportunity" : ""}`,
      tables: { read: ["partner", "product"], write: ["sale_order", "sale_line", "doc_link"] },
    });
    return id;
  });
}

function editableOrder(S, orderId) {
  const o = must(S.get("SELECT * FROM sale_order WHERE id = ?", [orderId]), "Sales order");
  if (!["quotation", "sent"].includes(o.state)) throw new UserError(t("Only quotations can be edited. {n} is confirmed.", { n: o.number }));
  return o;
}

export function addSaleLine(S, orderId, { product_id, qty, unit_price = null, discount_pct = 0 }, { quiet = false } = {}) {
  return S.tx(() => {
    const o = editableOrder(S, orderId);
    const p = must(S.get("SELECT * FROM product WHERE id = ?", [product_id]), "Product");
    if (!p.can_sell) throw new UserError(t("{c} cannot be sold (Sales view: Can be sold is off)", { c: p.code }));
    qty = Number(qty);
    if (!(qty > 0)) throw new UserError(t("Quantity must be greater than 0"));
    const price = unit_price === null || unit_price === undefined ? p.sale_price : Number(unit_price);
    if (!(price >= 0)) throw new UserError(t("Unit price cannot be negative"));
    discount_pct = Number(discount_pct || 0);
    if (discount_pct < 0 || discount_pct > 100) throw new UserError(t("Discount must be between 0 and 100 %"));
    const id = S.insert("sale_line", { order_id: orderId, product_id, qty, unit_price: price, discount_pct, tax_pct: Number(S.setting("tax_pct", "16")) });
    if (!quiet) logEvent(S, { command: "addSaleLine", doc_type: "sale_order", doc_id: orderId, doc_number: o.number, message: `${o.number}: added ${qty} × ${p.code} at ${(price / 100).toFixed(2)}`, tables: { read: ["product"], write: ["sale_line"] } });
    return id;
  });
}
export function updateSaleLine(S, lineId, changes) {
  return S.tx(() => {
    const l = must(S.get("SELECT * FROM sale_line WHERE id = ?", [lineId]), "Line");
    const o = editableOrder(S, l.order_id);
    const upd = {};
    if (changes.qty !== undefined) { if (!(Number(changes.qty) > 0)) throw new UserError(t("Quantity must be greater than 0")); upd.qty = Number(changes.qty); }
    if (changes.unit_price !== undefined) { if (!(Number(changes.unit_price) >= 0)) throw new UserError(t("Unit price cannot be negative")); upd.unit_price = Number(changes.unit_price); }
    if (changes.discount_pct !== undefined) {
      const d = Number(changes.discount_pct);
      if (!(d >= 0 && d <= 100)) throw new UserError(t("Discount must be between 0 and 100 %"));
      upd.discount_pct = d;
    }
    S.update("sale_line", lineId, upd);
    logEvent(S, { command: "updateSaleLine", doc_type: "sale_order", doc_id: o.id, doc_number: o.number, message: `${o.number}: line updated`, payload: upd, tables: { write: ["sale_line"] } });
  });
}
export function deleteSaleLine(S, lineId) {
  return S.tx(() => {
    const l = must(S.get("SELECT * FROM sale_line WHERE id = ?", [lineId]), "Line");
    const o = editableOrder(S, l.order_id);
    S.run("DELETE FROM sale_line WHERE id = ?", [lineId]);
    logEvent(S, { command: "deleteSaleLine", doc_type: "sale_order", doc_id: o.id, doc_number: o.number, message: `${o.number}: line removed`, tables: { write: ["sale_line"] } });
  });
}

/** Line amount = qty × unit price × (1 − discount). Tax 16 %. Margin = Σ qty × (net price − cost). */
export function lineAmounts(l) {
  const subtotal = Math.round(l.qty * l.unit_price * (1 - (l.discount_pct || 0) / 100));
  const tax = Math.round(subtotal * (l.tax_pct ?? 16) / 100);
  const margin = subtotal - Math.round(l.qty * (l.cost || 0));
  return { subtotal, tax, total: subtotal + tax, margin };
}

export function orderDetail(S, id) {
  const o = must(S.get(`SELECT o.*, p.name AS partner_name, p.code AS partner_code, op.name AS opportunity_name, pt.name AS term_name
    FROM sale_order o JOIN partner p ON p.id = o.partner_id LEFT JOIN opportunity op ON op.id = o.opportunity_id
    LEFT JOIN payment_term pt ON pt.id = o.payment_term_id WHERE o.id = ?`, [id]), "Sales order");
  o.lines = S.all(`SELECT l.*, p.code, p.name, p.uom, p.cost, p.track_inventory FROM sale_line l JOIN product p ON p.id = l.product_id
    WHERE l.order_id = ? ORDER BY l.id`, [id]).map((l) => {
    const a = lineAmounts(l);
    const free = l.track_inventory ? freeQty(S, l.product_id) : Infinity;
    const forecast = l.track_inventory ? forecastQty(S, l.product_id) : Infinity;
    return { ...l, ...a, free, forecast, available: o.state === "sale" ? null : !l.track_inventory || l.qty <= free };
  });
  o.amount_untaxed = o.lines.reduce((s, l) => s + l.subtotal, 0);
  o.amount_tax = o.lines.reduce((s, l) => s + l.tax, 0);
  o.amount_total = o.amount_untaxed + o.amount_tax;
  o.margin = o.lines.reduce((s, l) => s + l.margin, 0);
  o.margin_pct = o.amount_untaxed ? o.margin / o.amount_untaxed : null;
  o.pickings = S.all("SELECT id, number, state, done_date, scheduled_date FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? ORDER BY id", [id]);
  o.invoices = S.all("SELECT id, number, state, payment_state, amount_total FROM invoice WHERE origin_type = 'sale_order' AND origin_id = ? ORDER BY id", [id]);
  const ordered = o.lines.reduce((s, l) => s + l.qty, 0);
  const delivered = o.lines.reduce((s, l) => s + l.delivered_qty, 0);
  const invoiced = o.lines.reduce((s, l) => s + l.invoiced_qty, 0);
  o.delivery_status = o.state !== "sale" ? null : delivered === 0 ? "to_deliver" : delivered < ordered ? "partial" : "delivered";
  o.invoice_status = o.state !== "sale" ? null : (S.setting("invoice_policy") === "ordered" ? invoiced < ordered : invoiced < delivered) ? "to_invoice" : invoiced > 0 ? "invoiced" : "nothing";
  return o;
}

export function sendQuotation(S, id) {
  return S.tx(() => {
    const o = editableOrder(S, id);
    if (!S.get("SELECT 1 FROM sale_line WHERE order_id = ?", [id])) throw new UserError(t("Add at least one product line first"));
    S.update("sale_order", id, { state: "sent" });
    logEvent(S, { command: "sendQuotation", doc_type: "sale_order", doc_id: id, doc_number: o.number, message: `Quotation ${o.number} sent to the customer`, tables: { write: ["sale_order"] } });
  });
}

/**
 * Confirm a quotation: it becomes a sales order, a delivery (WH/OUT) is
 * created and free stock is reserved. markWon: also mark the linked
 * opportunity as won.
 */
export function confirmSalesOrder(S, id, { markWon = true } = {}) {
  return S.tx(() => {
    const o = editableOrder(S, id);
    const lines = S.all("SELECT l.*, p.track_inventory, p.code FROM sale_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [id]);
    if (!lines.length) throw new UserError(t("Add at least one product line first"));
    const today = S.today();
    const commitment = addDays(today, Number(S.setting("promise_days", "3")));
    S.update("sale_order", id, { state: "sale", confirmed_at: today, commitment_date: commitment });
    const stockLines = lines.filter((l) => l.track_inventory);
    let picking = null;
    if (stockLines.length) {
      picking = createPicking(S, {
        type: "out", partner_id: o.partner_id, origin_type: "sale_order", origin_id: id, scheduled_date: commitment,
        moves: stockLines.map((l) => ({ product_id: l.product_id, demand_qty: l.qty, sale_line_id: l.id })),
      });
      link(S, "sale_order", id, "picking", picking.id, "delivered by");
    }
    // Services / non-stock lines count as delivered at confirmation.
    for (const l of lines.filter((x) => !x.track_inventory)) S.update("sale_line", l.id, { delivered_qty: l.qty });
    S.run("UPDATE partner SET lifecycle_stage = 'active' WHERE id = ? AND (lifecycle_stage IS NULL OR lifecycle_stage IN ('prospect','at_risk'))", [o.partner_id]);
    let reserveTxt = "";
    if (picking) {
      const r = S.get("SELECT SUM(reserved_qty) AS res, SUM(demand_qty) AS dem FROM move WHERE picking_id = ?", [picking.id]);
      reserveTxt = r.res >= r.dem ? " — all stock reserved" : r.res > 0 ? ` — partially reserved (${r.res} of ${r.dem})` : " — nothing in stock: waiting for replenishment";
    }
    logEvent(S, {
      command: "confirmSalesOrder", doc_type: "sale_order", doc_id: id, doc_number: o.number,
      message: `Sales order ${o.number} confirmed${picking ? `; delivery ${picking.number} created (due ${commitment})${reserveTxt}` : ""}`,
      payload: { commitment_date: commitment, delivery: picking?.number || null },
      tables: { read: ["sale_line", "product", "stock_quant"], write: ["sale_order", "picking", "move", "doc_link", "partner"] },
    });
    if (o.opportunity_id && markWon) {
      const op = S.get("SELECT * FROM opportunity WHERE id = ?", [o.opportunity_id]);
      if (op && op.status === "open") {
        const won = S.get("SELECT id FROM crm_stage WHERE is_won = 1 ORDER BY sequence LIMIT 1");
        S.update("opportunity", op.id, { status: "won", probability: 100, stage_id: won ? won.id : op.stage_id, closed_at: today });
        logEvent(S, { command: "markWon", doc_type: "opportunity", doc_id: op.id, doc_number: op.name, message: `Opportunity "${op.name}" marked as won (order ${o.number} confirmed)`, tables: { write: ["opportunity"] } });
      }
    }
    forecastChanged(S, stockLines.map((l) => l.product_id));
    return { picking };
  });
}

export function cancelSalesOrder(S, id) {
  return S.tx(() => {
    const o = must(S.get("SELECT * FROM sale_order WHERE id = ?", [id]), "Sales order");
    if (o.state === "cancel") return;
    if (S.get("SELECT 1 FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND state = 'done'", [id])) {
      throw new UserError(t("{n} has a delivery that is already done: it cannot be cancelled", { n: o.number }));
    }
    if (S.get("SELECT 1 FROM invoice WHERE origin_type = 'sale_order' AND origin_id = ? AND state = 'posted'", [id])) {
      throw new UserError(t("{n} has a posted invoice: it cannot be cancelled", { n: o.number }));
    }
    for (const k of S.all("SELECT id FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND state NOT IN ('done','cancel')", [id])) cancelPicking(S, k.id, { quiet: true });
    for (const inv of S.all("SELECT id FROM invoice WHERE origin_type = 'sale_order' AND origin_id = ? AND state = 'draft'", [id])) {
      for (const il of S.all("SELECT * FROM invoice_line WHERE invoice_id = ?", [inv.id])) {
        if (il.sale_line_id) S.run("UPDATE sale_line SET invoiced_qty = invoiced_qty - ? WHERE id = ?", [il.qty, il.sale_line_id]);
      }
      S.update("invoice", inv.id, { state: "cancel" });
    }
    S.update("sale_order", id, { state: "cancel" });
    logEvent(S, { command: "cancelSalesOrder", doc_type: "sale_order", doc_id: id, doc_number: o.number, message: `Sales order ${o.number} cancelled`, tables: { write: ["sale_order", "picking", "move"] } });
  });
}

/** Back to quotation (only a cancelled order with nothing done). */
export function resetToQuotation(S, id) {
  return S.tx(() => {
    const o = must(S.get("SELECT * FROM sale_order WHERE id = ?", [id]), "Sales order");
    if (o.state !== "cancel") throw new UserError(t("Only cancelled orders can be set back to quotation"));
    S.update("sale_order", id, { state: "quotation", confirmed_at: null });
    S.run("UPDATE sale_line SET delivered_qty = 0, invoiced_qty = 0 WHERE order_id = ?", [id]);
    logEvent(S, { command: "resetToQuotation", doc_type: "sale_order", doc_id: id, doc_number: o.number, message: `${o.number} set back to quotation`, tables: { write: ["sale_order"] } });
  });
}
