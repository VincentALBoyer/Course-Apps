/* "Behind the scenes": the event log of the document on screen (or the
 * whole company), with a short "why did that happen?" for automatic
 * effects, and the Data tab: tables read/written, the document as
 * relational rows and as one JSON document (relational vs NoSQL). */
import { h } from "./dom.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { date } from "./components.js?v=dev";

export const WHY = {
  confirmSalesOrder: "Confirming the order created the delivery (WH/OUT) and reserved free stock, oldest orders first. If stock is short the delivery waits and the forecast drops — look at Inventory → Replenishment.",
  confirmPurchaseOrder: "Confirming the RFQ turned it into a purchase order: expected date = today + vendor lead time, and a receipt (WH/IN) is now expected. The forecast went up.",
  orderReplenishment: "The reorder rule found forecast < min, so To order = max − forecast went on the cheapest valid vendor's open RFQ (one RFQ per vendor).",
  autoReplenish: "An automatic reorder rule did this by itself: forecast < min → order up to max on the cheapest valid vendor's RFQ.",
  validateReceipt: "Stock went up by the accepted quantity, the purchase order's received quantity was updated, and deliveries waiting for this product were reserved again.",
  validateDelivery: "Stock went down, the sales order's delivered quantity went up. Customer invoices follow delivered quantities.",
  createInvoice: "The draft invoice takes the delivered quantities not yet invoiced (invoicing policy: delivered quantities).",
  createBill: "The draft bill takes the received quantities not yet billed. Compare it with the PO and the receipt before posting (three-way match).",
  postBill: "Posting compared bill, PO and receipt. If they disagree, payment is blocked until the bill is corrected.",
  postInvoice: "Posting gave the invoice its number and due date (payment term). It is now in accounts receivable (DSO).",
  customerPayment: "The payment reduced accounts receivable. Paid invoices no longer count in DSO.",
  vendorPayment: "The payment reduced accounts payable (DPO).",
  npsSurvey: "After the last delivery of an order the customer answered an NPS survey: late or split deliveries lower the score.",
  markWon: "The opportunity is won: probability 100 %. A deal is not a transaction — the sales order carries the products.",
  applyInventory: "The counted quantity replaced the system quantity; the difference is an inventory adjustment.",
  scenarioEvent: "Something happened outside the company (a scenario or incident event).",
  import: "The import wrote all rows in one transaction: if one row had failed, nothing would have been saved.",
};

export function docEvents(S, type, id) {
  if (!type) return S.all("SELECT * FROM event_log ORDER BY id DESC LIMIT 40");
  return S.all("SELECT * FROM event_log WHERE doc_type = ? AND doc_id = ? ORDER BY id DESC", [type, id]);
}

export function eventItem(e) {
  const tables = e.tables_json ? JSON.parse(e.tables_json) : null;
  return h("li", { class: `ev ev-${e.actor}` },
    h("div", { class: "ev-head" }, h("span", { class: "ev-date" }, date(e.ts_virtual)), h("span", { class: `ev-actor actor-${e.actor}` }, t(e.actor)), h("code", { class: "ev-cmd" }, e.command)),
    h("div", { class: "ev-msg" }, e.message),
    tables ? h("div", { class: "ev-tables" }, tables.read?.length ? [h("span", { class: "muted" }, t("reads") + " "), tables.read.map((x) => h("code", { class: "tbl r" }, x))] : null,
      tables.write?.length ? [h("span", { class: "muted" }, " " + t("writes") + " "), tables.write.map((x) => h("code", { class: "tbl w" }, x))] : null) : null,
    WHY[e.command] && e.actor !== "user" ? h("details", { class: "why" }, h("summary", null, t("Why did that happen?")), h("p", null, t(WHY[e.command]))) : null,
    WHY[e.command] && e.actor === "user" ? h("details", { class: "why" }, h("summary", null, t("What did this do?")), h("p", null, t(WHY[e.command]))) : null);
}

/** Chatter-like log under a form. */
export function chatter(S, type, id) {
  const evs = docEvents(S, type, id);
  return h("div", { class: "chatter" }, h("h3", null, t("Log")), evs.length ? h("ul", { class: "evlist" }, evs.map(eventItem)) : h("p", { class: "muted" }, t("No events yet.")));
}

const DOC_TABLES = {
  sale_order: ["sale_order", "sale_line", "order_id"],
  purchase_order: ["purchase_order", "purchase_line", "order_id"],
  picking: ["picking", "move", "picking_id"],
  invoice: ["invoice", "invoice_line", "invoice_id"],
  opportunity: ["opportunity", "activity", "opportunity_id"],
  partner: ["partner", null, null],
  product: ["product", "vendor_price", "product_id"],
};

function miniTable(rows) {
  if (!rows.length) return h("p", { class: "muted" }, t("(no rows)"));
  const cols = Object.keys(rows[0]);
  return h("div", { class: "table-wrap mini" }, h("table", null, h("thead", null, h("tr", null, cols.map((c) => h("th", { class: "text" }, c)))),
    h("tbody", null, rows.map((r) => h("tr", null, cols.map((c) => h("td", { class: "text" }, r[c] === null ? "NULL" : String(r[c]))))))));
}

/** Data tab: the same document as relational rows and as one JSON document. */
export function dataTab(S, type, id) {
  const spec = DOC_TABLES[type];
  if (!spec) return h("p", null, "—");
  const [head, lines, fk] = spec;
  const header = S.all(`SELECT * FROM ${head} WHERE id = ?`, [id]);
  const lineRows = lines ? S.all(`SELECT * FROM ${lines} WHERE ${fk} = ? ORDER BY id`, [id]) : [];
  const touched = { read: new Set(), write: new Set() };
  for (const e of S.all("SELECT tables_json FROM event_log WHERE doc_type = ? AND doc_id = ? AND tables_json IS NOT NULL", [type, id])) {
    const tj = JSON.parse(e.tables_json);
    (tj.read || []).forEach((x) => touched.read.add(x));
    (tj.write || []).forEach((x) => touched.write.add(x));
  }
  const links = S.all("SELECT * FROM doc_link WHERE (from_type = ? AND from_id = ?) OR (to_type = ? AND to_id = ?)", [type, id, type, id]);
  const json = { ...header[0], [lines || "lines"]: lineRows.map((l) => { const { [fk]: _, ...rest } = l; return rest; }), links: links.map((l) => ({ relation: l.relation, from: `${l.from_type}#${l.from_id}`, to: `${l.to_type}#${l.to_id}` })) };
  return h("div", { class: "datatab" },
    h("p", { class: "muted" }, t("One database, many modules: this document lives in these tables. Every module (sales, inventory, purchase, invoicing) reads and writes the same database.")),
    h("div", { class: "row gap" },
      h("div", null, h("b", null, t("Tables read")), " ", [...touched.read].map((x) => h("code", { class: "tbl r" }, x))),
      h("div", null, h("b", null, t("Tables written")), " ", [...touched.write].map((x) => h("code", { class: "tbl w" }, x)))),
    h("div", { class: "dt-grid" },
      h("div", null, h("h4", null, t("Relational rows (SQL)")), h("p", { class: "small muted" }, `${head}`), miniTable(header), lines ? [h("p", { class: "small muted" }, `${lines} (${fk} = ${id})`), miniTable(lineRows)] : null,
        links.length ? [h("p", { class: "small muted" }, "doc_link"), miniTable(links)] : null),
      h("div", null, h("h4", null, t("One JSON document (NoSQL)")), h("pre", { class: "json" }, JSON.stringify(json, null, 2)))));
}

/** The right-hand panel. */
export function behindPanel(S, doc) {
  const evs = docEvents(S, doc?.type, doc?.id);
  return h("div", { class: "side-inner" },
    h("h2", null, "🔍 ", t("Behind the scenes")),
    h("p", { class: "muted small" }, doc ? t("Events of the document on screen, newest first.") : t("Latest events of the whole company, newest first.")),
    evs.length ? h("ul", { class: "evlist" }, evs.map(eventItem)) : h("p", { class: "muted" }, t("No events yet.")));
}
