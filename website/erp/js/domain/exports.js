/* Exports: the process-mining event log (CSV) and a star schema for
 * Power BI (fact and dimension tables; money in pesos). */
import { addDays, diffDays, toCSV } from "../core/util.js?v=dev";

const pesos = (c) => (c === null || c === undefined ? null : Math.round(c) / 100);

const ACTIVITY = {
  createQuotation: "Create Quotation", confirmSalesOrder: "Create SO", validateDelivery: "Delivery", postInvoice: "Customer Invoice", customerPayment: "Customer Payment",
  createRFQ: "Create RFQ", confirmPurchaseOrder: "Create PO", validateReceipt: "Goods Receipt", postBill: "Vendor Bill", vendorPayment: "Payment",
};

/**
 * Event log in process-mining format: case_id, activity, timestamp, resource,
 * document, product, qty, amount. Cases = sales orders and purchase orders.
 */
export function eventLog(S) {
  const events = S.all(`SELECT * FROM event_log WHERE command IN (${Object.keys(ACTIVITY).map(() => "?").join(",")}) ORDER BY id`, Object.keys(ACTIVITY));
  const perDay = {};
  const rows = [];
  for (const e of events) {
    let caseId = null, doc = e.doc_number, product = "", qty = null, amount = null;
    if (e.doc_type === "sale_order" || e.doc_type === "purchase_order") {
      caseId = e.doc_number;
      const table = e.doc_type === "sale_order" ? "sale_line" : "purchase_line";
      const lines = S.all(`SELECT l.qty, l.unit_price, p.code FROM ${table} l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?`, [e.doc_id]);
      product = lines.map((l) => l.code).join("+");
      qty = lines.reduce((s, l) => s + l.qty, 0);
      amount = pesos(lines.reduce((s, l) => s + Math.round(l.qty * l.unit_price), 0));
    } else if (e.doc_type === "picking") {
      const k = S.get("SELECT * FROM picking WHERE id = ?", [e.doc_id]);
      if (!k) continue;
      caseId = S.val(`SELECT number FROM ${k.origin_type} WHERE id = ?`, [k.origin_id]);
      const ms = S.all("SELECT m.done_qty, p.code FROM move m JOIN product p ON p.id = m.product_id WHERE m.picking_id = ? AND m.done_qty > 0", [k.id]);
      product = ms.map((m) => m.code).join("+");
      qty = ms.reduce((s, m) => s + m.done_qty, 0);
    } else if (e.doc_type === "invoice") {
      const inv = S.get("SELECT * FROM invoice WHERE id = ?", [e.doc_id]);
      if (!inv || !inv.origin_type) continue;
      caseId = S.val(`SELECT number FROM ${inv.origin_type} WHERE id = ?`, [inv.origin_id]);
      const ls = S.all("SELECT l.qty, p.code FROM invoice_line l JOIN product p ON p.id = l.product_id WHERE l.invoice_id = ?", [inv.id]);
      product = ls.map((l) => l.code).join("+");
      qty = ls.reduce((s, l) => s + l.qty, 0);
      if (e.command.endsWith("Payment")) {
        const pay = S.get("SELECT * FROM payment WHERE invoice_id = ? ORDER BY id DESC LIMIT 1", [inv.id]);
        amount = pesos(pay ? pay.amount : inv.amount_paid);
      } else amount = pesos(inv.amount_total);
      doc = inv.number || doc;
    }
    if (!caseId) continue;
    const day = e.ts_virtual;
    perDay[day] = (perDay[day] || 0) + 1;
    const minutes = 8 * 60 + perDay[day];
    const ts = `${day} ${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;
    rows.push({ case_id: caseId, activity: ACTIVITY[e.command], timestamp: ts, resource: e.actor, document: doc, product, qty, amount });
  }
  return rows;
}
export const EVENT_LOG_COLUMNS = ["case_id", "activity", "timestamp", "resource", "document", "product", "qty", "amount"];
export const eventLogCSV = (S) => toCSV(eventLog(S), EVENT_LOG_COLUMNS);

/** Star schema for Power BI: { tableName: rows }. Keys: *_id; dates as yyyy-mm-dd plus date_key. */
export function starSchema(S) {
  const dk = (d) => (d ? Number(d.replace(/-/g, "")) : null);
  const t = {};
  t.dim_product = S.all(`SELECT id AS product_id, code, name, category, uom, sale_price / 100.0 AS sale_price, cost / 100.0 AS cost, track_inventory, can_sell, can_purchase FROM product`);
  t.dim_customer = S.all(`SELECT p.id AS customer_id, p.code, p.name, p.city, p.segment, p.lifecycle_stage, p.demand_avg_week, p.demand_cv, pt.name AS payment_term
    FROM partner p LEFT JOIN payment_term pt ON pt.id = p.customer_term_id WHERE p.is_customer = 1`);
  t.dim_supplier = S.all(`SELECT p.id AS supplier_id, p.code, p.name, p.city, p.kraljic_impact, p.kraljic_risk,
    CASE WHEN p.kraljic_impact >= 3 AND p.kraljic_risk >= 3 THEN 'Strategic' WHEN p.kraljic_impact >= 3 THEN 'Leverage' WHEN p.kraljic_risk >= 3 THEN 'Bottleneck' WHEN p.kraljic_impact IS NOT NULL THEN 'Non-critical' END AS kraljic_quadrant,
    pt.name AS payment_term FROM partner p LEFT JOIN payment_term pt ON pt.id = p.vendor_term_id WHERE p.is_vendor = 1`);
  t.dim_stage = S.all(`SELECT id AS stage_id, name, sequence, probability, is_won FROM crm_stage`);
  t.fact_opportunity = S.all(`SELECT id AS opportunity_id, partner_id AS customer_id, stage_id, name, expected_revenue / 100.0 AS expected_revenue, probability, status, lost_reason, created_at, closed_at FROM opportunity`)
    .map((r) => ({ ...r, created_date_key: dk(r.created_at) }));
  t.fact_sales_line = S.all(`SELECT l.id AS sales_line_id, o.number AS order_number, o.partner_id AS customer_id, l.product_id, o.state, o.order_date, o.confirmed_at, o.commitment_date,
      l.qty, l.unit_price / 100.0 AS unit_price, l.discount_pct, l.qty * l.unit_price * (1 - l.discount_pct / 100.0) / 100.0 AS amount_untaxed,
      l.qty * p.cost / 100.0 AS cost_amount, l.delivered_qty, l.invoiced_qty, o.origin
    FROM sale_line l JOIN sale_order o ON o.id = l.order_id JOIN product p ON p.id = l.product_id`).map((r) => ({ ...r, order_date_key: dk(r.order_date) }));
  t.fact_purchase_line = S.all(`SELECT l.id AS purchase_line_id, o.number AS order_number, o.vendor_id AS supplier_id, l.product_id, o.state, o.order_date, o.confirmed_at, o.expected_date,
      l.qty, l.unit_price / 100.0 AS unit_price, l.list_price / 100.0 AS list_price, l.qty * l.unit_price / 100.0 AS amount_untaxed,
      l.received_qty, l.rejected_qty, l.billed_qty, l.lead_time_days
    FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id`).map((r) => ({ ...r, order_date_key: dk(r.order_date) }));
  t.fact_stock_move = S.all(`SELECT m.id AS move_id, k.number AS transfer, k.type AS direction, m.product_id, k.partner_id, k.scheduled_date, k.done_date, k.state,
      m.demand_qty, m.done_qty, m.rejected_qty, CASE WHEN k.type = 'in' THEN m.done_qty - m.rejected_qty ELSE -m.done_qty END AS stock_change,
      CASE WHEN k.state = 'done' THEN (CASE WHEN k.done_date <= k.scheduled_date THEN 1 ELSE 0 END) END AS on_time
    FROM move m JOIN picking k ON k.id = m.picking_id`).map((r) => ({ ...r, done_date_key: dk(r.done_date) }));
  t.fact_invoice = S.all(`SELECT i.id AS invoice_id, i.number, CASE i.type WHEN 'out' THEN 'customer invoice' ELSE 'vendor bill' END AS kind, i.partner_id,
      i.state, i.payment_state, i.invoice_date, i.due_date, i.amount_untaxed / 100.0 AS amount_untaxed, i.amount_tax / 100.0 AS amount_tax,
      i.amount_total / 100.0 AS amount_total, i.amount_paid / 100.0 AS amount_paid, (i.amount_total - i.amount_paid) / 100.0 AS amount_due,
      (SELECT SUM(l.qty * l.cost) / 100.0 FROM invoice_line l WHERE l.invoice_id = i.id) AS cogs
    FROM invoice i WHERE i.state = 'posted'`).map((r) => ({ ...r, invoice_date_key: dk(r.invoice_date) }));
  t.fact_payment = S.all(`SELECT y.id AS payment_id, y.number, i.number AS invoice_number, CASE i.type WHEN 'out' THEN 'received' ELSE 'paid' END AS direction, i.partner_id,
      y.amount / 100.0 AS amount, y.date, i.invoice_date, i.due_date, CAST(julianday(y.date) - julianday(i.invoice_date) AS INTEGER) AS days_to_pay
    FROM payment y JOIN invoice i ON i.id = y.invoice_id`).map((r) => ({ ...r, date_key: dk(r.date) }));
  t.fact_stock_daily = S.all(`SELECT date, product_id, on_hand, value / 100.0 AS value FROM stock_snapshot ORDER BY date, product_id`).map((r) => ({ ...r, date_key: dk(r.date) }));
  t.fact_nps = S.all(`SELECT n.id AS response_id, n.partner_id AS customer_id, o.number AS order_number, n.score, n.date, n.reason,
      CASE WHEN n.score >= 9 THEN 'promoter' WHEN n.score >= 7 THEN 'passive' ELSE 'detractor' END AS category FROM nps_response n LEFT JOIN sale_order o ON o.id = n.sale_order_id`);
  // date dimension: start date → virtual date
  const from = S.setting("start_date"), to = S.today();
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  t.dim_date = [];
  for (let i = 0, n = Math.max(0, diffDays(from, to)); i <= n; i++) {
    const d = addDays(from, i);
    const dt = new Date(`${d}T00:00:00Z`);
    t.dim_date.push({ date_key: dk(d), date: d, year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, month_name: months[dt.getUTCMonth()], week: Math.floor(i / 7) + 1, weekday: dt.getUTCDay() === 0 ? 7 : dt.getUTCDay() });
  }
  return t;
}

/** Relationships to create in Power BI (shown in the export dialog and README). */
export const STAR_RELATIONSHIPS = [
  ["fact_sales_line.product_id", "dim_product.product_id"], ["fact_sales_line.customer_id", "dim_customer.customer_id"], ["fact_sales_line.order_date_key", "dim_date.date_key"],
  ["fact_purchase_line.product_id", "dim_product.product_id"], ["fact_purchase_line.supplier_id", "dim_supplier.supplier_id"], ["fact_purchase_line.order_date_key", "dim_date.date_key"],
  ["fact_stock_move.product_id", "dim_product.product_id"], ["fact_stock_move.done_date_key", "dim_date.date_key"],
  ["fact_stock_daily.product_id", "dim_product.product_id"], ["fact_stock_daily.date_key", "dim_date.date_key"],
  ["fact_invoice.invoice_date_key", "dim_date.date_key"], ["fact_payment.date_key", "dim_date.date_key"],
  ["fact_opportunity.customer_id", "dim_customer.customer_id"], ["fact_opportunity.stage_id", "dim_stage.stage_id"], ["fact_nps.customer_id", "dim_customer.customer_id"],
];

export function starSchemaReadme(S) {
  return [
    `EduERP star schema — ${S.setting("company_name")} — exported on virtual date ${S.today()}`,
    "",
    "Power BI Desktop (Windows): Get data → Excel workbook → choose star_schema.xlsx → tick every table → Load.",
    "  (or Get data → Text/CSV for each CSV file in this folder). Then Model view → create these relationships:",
    ...STAR_RELATIONSHIPS.map(([a, b]) => `  ${a}  →  ${b}`),
    "",
    "macOS: Power BI Desktop does not run on macOS. Use a lab PC / Windows virtual machine, or Power BI in the browser",
    "  (app.powerbi.com → Create → semantic model from an Excel file uploaded to OneDrive), or Excel PivotTables.",
    "",
    "Money is in Mexican pesos. fact_invoice.partner_id is a customer (customer invoice) or a supplier (vendor bill).",
    "CSV files are UTF-8 with BOM (accents display correctly in Excel on Windows and macOS).",
  ].join("\r\n");
}
