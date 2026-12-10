/* Invoicing: customer invoices from sales orders (delivered quantities by
 * default), vendor bills from purchase orders (received − billed), the
 * three-way match (PO / receipt / bill) and payments. No general ledger. */
import { UserError, addDays } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, link, nextNumber, must, activeModifiers } from "./core.js?v=dev";

function recompute(S, invId) {
  const lines = S.all("SELECT * FROM invoice_line WHERE invoice_id = ?", [invId]);
  let untaxed = 0, tax = 0;
  for (const l of lines) {
    const sub = Math.round(l.qty * l.unit_price);
    untaxed += sub;
    tax += Math.round(sub * l.tax_pct / 100);
  }
  S.update("invoice", invId, { amount_untaxed: untaxed, amount_tax: tax, amount_total: untaxed + tax });
}

export function invoiceDetail(S, id) {
  const inv = must(S.get(`SELECT i.*, p.name AS partner_name, p.code AS partner_code FROM invoice i JOIN partner p ON p.id = i.partner_id WHERE i.id = ?`, [id]), "Invoice");
  inv.lines = S.all(`SELECT l.*, p.code, p.name, p.uom FROM invoice_line l JOIN product p ON p.id = l.product_id WHERE l.invoice_id = ? ORDER BY l.id`, [id])
    .map((l) => { const sub = Math.round(l.qty * l.unit_price); return { ...l, subtotal: sub, tax: Math.round(sub * l.tax_pct / 100) }; });
  inv.payments = S.all("SELECT * FROM payment WHERE invoice_id = ? ORDER BY id", [id]);
  inv.residual = inv.amount_total - inv.amount_paid;
  inv.origin_number = inv.origin_type === "sale_order" ? S.val("SELECT number FROM sale_order WHERE id = ?", [inv.origin_id])
    : inv.origin_type === "purchase_order" ? S.val("SELECT number FROM purchase_order WHERE id = ?", [inv.origin_id]) : null;
  inv.overdue = inv.state === "posted" && inv.payment_state !== "paid" && inv.due_date && S.today() > inv.due_date;
  if (inv.type === "in") inv.match = billCheck(S, id);
  return inv;
}

/** Create a draft customer invoice for what can be invoiced on a sales order. */
export function createCustomerInvoice(S, orderId) {
  return S.tx(() => {
    const o = must(S.get("SELECT * FROM sale_order WHERE id = ?", [orderId]), "Sales order");
    if (o.state !== "sale") throw new UserError(t("Confirm the order before invoicing"));
    const policy = S.setting("invoice_policy", "delivered");
    const lines = S.all("SELECT l.*, p.cost, p.code FROM sale_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [orderId])
      .map((l) => ({ ...l, to_invoice: (policy === "ordered" ? l.qty : l.delivered_qty) - l.invoiced_qty }))
      .filter((l) => l.to_invoice > 0);
    if (!lines.length) {
      throw new UserError(policy === "ordered" ? t("Nothing left to invoice on {n}", { n: o.number })
        : t("Nothing to invoice on {n}: invoices follow delivered quantities. Validate the delivery first.", { n: o.number }));
    }
    const id = S.insert("invoice", { type: "out", partner_id: o.partner_id, origin_type: "sale_order", origin_id: orderId, state: "draft", created_at: S.today() });
    for (const l of lines) {
      const price = Math.round(l.unit_price * (1 - l.discount_pct / 100));
      S.insert("invoice_line", { invoice_id: id, product_id: l.product_id, qty: l.to_invoice, unit_price: price, tax_pct: l.tax_pct, cost: l.cost, sale_line_id: l.id });
      S.run("UPDATE sale_line SET invoiced_qty = invoiced_qty + ? WHERE id = ?", [l.to_invoice, l.id]);
    }
    recompute(S, id);
    link(S, "sale_order", orderId, "invoice", id, "invoiced by");
    logEvent(S, {
      command: "createInvoice", doc_type: "invoice", doc_id: id, doc_number: `Draft invoice #${id}`,
      message: `Draft invoice created from ${o.number} (${policy} quantities): ${lines.map((l) => `${l.to_invoice} × ${l.code}`).join(", ")}`,
      tables: { read: ["sale_line"], write: ["invoice", "invoice_line", "sale_line", "doc_link"] },
    });
    return id;
  });
}

/** Create a draft vendor bill for what was received and not yet billed. */
export function createVendorBill(S, poId) {
  return S.tx(() => {
    const o = must(S.get("SELECT * FROM purchase_order WHERE id = ?", [poId]), "Purchase order");
    if (o.state !== "purchase") throw new UserError(t("Confirm the purchase order before billing"));
    const lines = S.all("SELECT l.*, p.code FROM purchase_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [poId])
      .map((l) => ({ ...l, to_bill: l.received_qty - l.billed_qty })).filter((l) => l.to_bill > 0);
    if (!lines.length) throw new UserError(t("Nothing to bill on {n}: bills follow received quantities. Receive the goods first.", { n: o.number }));
    // Challenge: the vendor makes a mistake on its next bill (bills more units than received).
    const err = activeModifiers(S, "bill_error").find((m) => m.data.vendor_id === o.vendor_id && !m.data.used);
    const id = S.insert("invoice", { type: "in", partner_id: o.vendor_id, origin_type: "purchase_order", origin_id: poId, state: "draft", created_at: S.today() });
    lines.forEach((l, i) => {
      let qty = l.to_bill, price = l.unit_price;
      if (err && i === 0) {
        qty += err.data.qty_delta || 0;
        if (err.data.price_pct) price = Math.round(price * (1 + err.data.price_pct / 100));
      }
      S.insert("invoice_line", { invoice_id: id, product_id: l.product_id, qty, unit_price: price, tax_pct: l.tax_pct, purchase_line_id: l.id });
      S.run("UPDATE purchase_line SET billed_qty = billed_qty + ? WHERE id = ?", [qty, l.id]);
    });
    if (err) S.run("UPDATE scheduled_event SET data_json = ? WHERE id = ?", [JSON.stringify({ ...err.data, used: true }), err.id]);
    recompute(S, id);
    link(S, "purchase_order", poId, "invoice", id, "billed by");
    logEvent(S, {
      command: "createBill", doc_type: "invoice", doc_id: id, doc_number: `Draft bill #${id}`,
      message: `Draft vendor bill created from ${o.number}: ${lines.map((l) => `${l.to_bill} × ${l.code}`).join(", ")}${err ? " — the vendor's document differs from the PO (check the three-way match)" : ""}`,
      tables: { read: ["purchase_line"], write: ["invoice", "invoice_line", "purchase_line", "doc_link"] },
    });
    return id;
  });
}

export function updateInvoiceLine(S, lineId, changes) {
  return S.tx(() => {
    const l = must(S.get("SELECT * FROM invoice_line WHERE id = ?", [lineId]), "Invoice line");
    const inv = S.get("SELECT * FROM invoice WHERE id = ?", [l.invoice_id]);
    if (inv.state !== "draft") throw new UserError(t("Only draft invoices can be edited"));
    const upd = {};
    if (changes.qty !== undefined) {
      const q = Number(changes.qty);
      if (!(q >= 0)) throw new UserError(t("Quantity must be ≥ 0"));
      upd.qty = q;
      const delta = q - l.qty;
      if (l.sale_line_id) S.run("UPDATE sale_line SET invoiced_qty = invoiced_qty + ? WHERE id = ?", [delta, l.sale_line_id]);
      if (l.purchase_line_id) S.run("UPDATE purchase_line SET billed_qty = billed_qty + ? WHERE id = ?", [delta, l.purchase_line_id]);
    }
    if (changes.unit_price !== undefined) {
      const p = Number(changes.unit_price);
      if (!(p >= 0)) throw new UserError(t("Unit price cannot be negative"));
      upd.unit_price = p;
    }
    S.update("invoice_line", lineId, upd);
    recompute(S, inv.id);
    logEvent(S, { command: "updateInvoiceLine", doc_type: "invoice", doc_id: inv.id, doc_number: inv.number || `Draft #${inv.id}`, message: `Invoice line corrected`, payload: { before: { qty: l.qty, unit_price: l.unit_price }, after: upd }, tables: { write: ["invoice_line", "invoice", inv.type === "in" ? "purchase_line" : "sale_line"] } });
  });
}

function termDays(S, inv) {
  const p = S.get("SELECT * FROM partner WHERE id = ?", [inv.partner_id]);
  let termId = inv.type === "out" ? p.customer_term_id : p.vendor_term_id;
  if (!termId && inv.type === "out" && inv.origin_type === "sale_order") termId = S.val("SELECT payment_term_id FROM sale_order WHERE id = ?", [inv.origin_id]);
  const days = termId ? S.val("SELECT days FROM payment_term WHERE id = ?", [termId]) : null;
  return days ?? 30;
}

export function postInvoice(S, id) {
  return S.tx(() => {
    const inv = must(S.get("SELECT * FROM invoice WHERE id = ?", [id]), "Invoice");
    if (inv.state !== "draft") throw new UserError(t("Only draft invoices can be posted"));
    if (!S.get("SELECT 1 FROM invoice_line WHERE invoice_id = ? AND qty > 0", [id])) throw new UserError(t("The invoice has no lines with a quantity"));
    const today = S.today();
    const number = nextNumber(S, inv.type === "out" ? "inv_out" : "inv_in");
    const due = addDays(today, termDays(S, inv));
    S.update("invoice", id, { state: "posted", number, invoice_date: today, due_date: due });
    let extra = "";
    if (inv.type === "in") {
      const m = billCheck(S, id);
      extra = m.ok ? " — three-way match OK (PO = receipt = bill)" : ` — THREE-WAY MATCH FAILED: ${m.issues.join("; ")}`;
    }
    logEvent(S, {
      command: inv.type === "out" ? "postInvoice" : "postBill", doc_type: "invoice", doc_id: id, doc_number: number,
      message: `${inv.type === "out" ? "Customer invoice" : "Vendor bill"} ${number} posted: ${(inv.amount_total / 100).toFixed(2)} due ${due}${extra}`,
      tables: { read: ["invoice_line", "payment_term"], write: ["invoice"] },
    });
    return number;
  });
}

export function cancelInvoice(S, id) {
  return S.tx(() => {
    const inv = must(S.get("SELECT * FROM invoice WHERE id = ?", [id]), "Invoice");
    if (inv.state !== "draft") throw new UserError(t("Only draft invoices can be cancelled"));
    for (const l of S.all("SELECT * FROM invoice_line WHERE invoice_id = ?", [id])) {
      if (l.sale_line_id) S.run("UPDATE sale_line SET invoiced_qty = invoiced_qty - ? WHERE id = ?", [l.qty, l.sale_line_id]);
      if (l.purchase_line_id) S.run("UPDATE purchase_line SET billed_qty = billed_qty - ? WHERE id = ?", [l.qty, l.purchase_line_id]);
    }
    S.update("invoice", id, { state: "cancel" });
    logEvent(S, { command: "cancelInvoice", doc_type: "invoice", doc_id: id, doc_number: `Draft #${id}`, message: `Draft ${inv.type === "out" ? "invoice" : "bill"} #${id} cancelled`, tables: { write: ["invoice", "invoice_line"] } });
  });
}

/**
 * Three-way match for one purchase order: per line, ordered vs received vs
 * billed quantity and PO price vs billed price. Only posted bills count as billed.
 */
export function threeWayMatch(S, poId) {
  const lines = S.all(`SELECT l.*, p.code, p.name FROM purchase_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ? ORDER BY l.id`, [poId]);
  const rows = lines.map((l) => {
    const billed = S.get(`SELECT COALESCE(SUM(il.qty), 0) AS q, COALESCE(SUM(il.qty * il.unit_price), 0) AS amt FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id
      WHERE il.purchase_line_id = ? AND i.state = 'posted'`, [l.id]);
    const bill_price = billed.q > 0 ? Math.round(billed.amt / billed.q) : null;
    const qty_ok = billed.q <= l.received_qty + 1e-9;
    const price_ok = bill_price === null || bill_price === l.unit_price;
    const status = !qty_ok || !price_ok ? "mismatch" : billed.q === 0 ? "to_bill" : billed.q < l.received_qty ? "partial" : "match";
    return { line_id: l.id, code: l.code, name: l.name, ordered: l.qty, received: l.received_qty, rejected: l.rejected_qty, billed: billed.q, po_price: l.unit_price, bill_price, qty_ok, price_ok, status };
  });
  const matched = rows.filter((r) => r.status === "match").length;
  return { rows, match_pct: rows.length ? matched / rows.length : null, ok: rows.every((r) => r.status !== "mismatch") };
}

/** Check one vendor bill against its PO lines (quantities received, PO prices). */
export function billCheck(S, invId) {
  const issues = [];
  for (const l of S.all(`SELECT il.*, p.code FROM invoice_line il JOIN product p ON p.id = il.product_id WHERE il.invoice_id = ?`, [invId])) {
    if (!l.purchase_line_id) continue;
    const pl = S.get("SELECT * FROM purchase_line WHERE id = ?", [l.purchase_line_id]);
    const otherBilled = S.val(`SELECT COALESCE(SUM(il.qty), 0) FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id
      WHERE il.purchase_line_id = ? AND i.state = 'posted' AND il.invoice_id <> ?`, [l.purchase_line_id, invId]) || 0;
    const allowed = pl.received_qty - otherBilled;
    if (l.qty > allowed + 1e-9) issues.push(t("{c}: billed {b} but only {r} received and not yet billed", { c: l.code, b: l.qty, r: allowed }));
    if (l.unit_price !== pl.unit_price) issues.push(t("{c}: billed price {b} ≠ PO price {p}", { c: l.code, b: (l.unit_price / 100).toFixed(2), p: (pl.unit_price / 100).toFixed(2) }));
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Register a payment. Vendor bills that fail the three-way match are blocked
 * unless a reason is given (it is written to the decision log).
 */
export function registerPayment(S, invId, { amount = null, date = null, override_reason = null } = {}) {
  return S.tx(() => {
    const inv = must(S.get("SELECT * FROM invoice WHERE id = ?", [invId]), "Invoice");
    if (inv.state !== "posted") throw new UserError(t("Post the invoice before registering a payment"));
    const residual = inv.amount_total - inv.amount_paid;
    if (residual <= 0) throw new UserError(t("{n} is already paid", { n: inv.number }));
    const amt = amount === null || amount === undefined ? residual : Math.round(Number(amount));
    if (!(amt > 0)) throw new UserError(t("Payment amount must be greater than 0"));
    if (amt > residual) throw new UserError(t("Payment ({a}) is more than the amount due ({r})", { a: (amt / 100).toFixed(2), r: (residual / 100).toFixed(2) }));
    if (inv.type === "in") {
      const m = billCheck(S, invId);
      if (!m.ok) {
        if (!override_reason) throw new UserError(t("Payment blocked: the three-way match failed. {issues}. Reverse this bill and create a corrected one from the purchase order, or give a reason to pay anyway.", { issues: m.issues.join("; ") }), m.issues);
        S.insert("decision_log", { date: S.today(), topic: "three-way match override", doc_type: "invoice", doc_id: invId, decision: `Paid ${inv.number} despite mismatch`, reason: override_reason });
      }
    }
    const payDate = date || S.today();
    const number = nextNumber(S, inv.type === "out" ? "pay_in" : "pay_out");
    const pid = S.insert("payment", { number, invoice_id: invId, amount: amt, date: payDate });
    const paid = inv.amount_paid + amt;
    S.update("invoice", invId, { amount_paid: paid, payment_state: paid >= inv.amount_total ? "paid" : "partial" });
    link(S, "invoice", invId, "payment", pid, "paid by");
    logEvent(S, {
      command: inv.type === "out" ? "customerPayment" : "vendorPayment", doc_type: "invoice", doc_id: invId, doc_number: inv.number,
      message: `Payment ${number} of ${(amt / 100).toFixed(2)} ${inv.type === "out" ? "received for" : "paid on"} ${inv.number}${paid >= inv.amount_total ? " (fully paid)" : ` (partial, ${((inv.amount_total - paid) / 100).toFixed(2)} still due)`}${inv.due_date && payDate > inv.due_date ? " — paid late" : ""}`,
      tables: { read: ["invoice"], write: ["payment", "invoice", "doc_link"] },
    });
    return pid;
  });
}

/** Cancel a posted bill that fails the match so a corrected one can be created (credit note idea). */
export function reverseBill(S, invId, reason) {
  return S.tx(() => {
    const inv = must(S.get("SELECT * FROM invoice WHERE id = ?", [invId]), "Invoice");
    if (inv.type !== "in" || inv.state !== "posted") throw new UserError(t("Only posted vendor bills can be reversed"));
    if (inv.amount_paid > 0) throw new UserError(t("{n} is already (partly) paid", { n: inv.number }));
    for (const l of S.all("SELECT * FROM invoice_line WHERE invoice_id = ?", [invId])) {
      if (l.purchase_line_id) S.run("UPDATE purchase_line SET billed_qty = billed_qty - ? WHERE id = ?", [l.qty, l.purchase_line_id]);
    }
    S.update("invoice", invId, { state: "cancel" });
    S.insert("decision_log", { date: S.today(), topic: "bill reversed", doc_type: "invoice", doc_id: invId, decision: `Reversed ${inv.number}`, reason: reason || "Three-way match failed" });
    logEvent(S, { command: "reverseBill", doc_type: "invoice", doc_id: invId, doc_number: inv.number, message: `Vendor bill ${inv.number} reversed (credit note): ${reason || "three-way match failed"}`, tables: { write: ["invoice", "purchase_line", "decision_log"] } });
  });
}
