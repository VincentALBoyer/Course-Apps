/* Reusable view pieces in the style of common ERPs: control panel with
 * breadcrumb, list view, status bar, smart buttons, form sheet, notebook
 * tabs, per-document log ("chatter") with a Data tab, glossary tooltips. */
import { h, modal } from "./dom.js?v=dev";
import { t, tr } from "../core/i18n.js?v=dev";
import { fmtMoney, fmtNum, fmtDate } from "../core/util.js?v=dev";

export const money = (c, o) => fmtMoney(c, o);
export const num = (x, d = 0) => fmtNum(x, d);
export const date = (d) => fmtDate(d);

/** Labels of the imports (kept here so components do not depend on the domain). */
const IMPORT_LABEL = { customers: "Customers", suppliers: "Suppliers", products_sales: "Products (sales view)", products_purchase: "Products (purchasing view)",
  products_inventory: "Products (inventory view)", opportunities: "Opportunities", vendor_prices: "Vendor prices", stock: "Stock (physical count)", reorder_rules: "Reorder rules" };
/** The ⬆ Import button of a list view (several kinds of record → a small menu). */
export function importButton(ids) {
  if (ids.length === 1) return btn("⬆ " + t("Import"), () => (location.hash = `#/import/${ids[0]}`), { tour: "btn-import", title: t("Import {x} from a spreadsheet", { x: t(IMPORT_LABEL[ids[0]]) }) });
  return h("details", { class: "dropdown", data: { tour: "btn-import" } },
    h("summary", { class: "btn" }, "⬆ " + t("Import"), " ▾"),
    h("div", { class: "dropdown-menu" }, ids.map((id) => h("a", { href: `#/import/${id}`, data: { tour: `import-${id}` } }, t(IMPORT_LABEL[id])))));
}

/** Breadcrumb + action buttons + optional search box and view switcher. */
export function controlPanel({ crumbs = [], buttons = [], search = null, switcher = null, extra = null }) {
  return h("div", { class: "cp" },
    h("div", { class: "cp-left" },
      h("nav", { class: "crumbs", "aria-label": t("Breadcrumb") }, crumbs.map((c, i) => [
        i ? h("span", { class: "sep" }, "/") : null,
        c.href && i < crumbs.length - 1 ? h("a", { href: c.href }, c.label) : h("span", { class: "crumb-current" }, c.label),
      ])),
      h("div", { class: "cp-buttons" }, buttons)),
    h("div", { class: "cp-right" }, extra, search ? h("input", { type: "search", class: "cp-search", placeholder: t("Search…"), value: search.value || "", "aria-label": t("Search"), on: { input: (e) => search.onInput(e.target.value) } }) : null,
      switcher ? h("div", { class: "switcher", role: "group" }, switcher.map((s) => h("button", { class: ["icon-btn", s.active && "active"], title: s.label, "aria-label": s.label, on: { click: s.onClick } }, s.icon))) : null));
}

export function btn(label, onClick, { primary = false, tour = null, disabled = false, title = null, small = false, danger = false, cls = null } = {}) {
  return h("button", { type: "button", class: ["btn", primary && "primary", small && "small", danger && "danger", cls], data: { tour }, disabled, title, on: { click: onClick } }, label);
}

/** columns: [{ key, label, fmt(value,row) → string|Node, text, cls(row), sum }] */
export function listView({ columns, rows, onOpen = null, empty = t("Nothing here yet."), tour = null, rowTour = null, footer = true, rowClass = null }) {
  if (!rows.length) return h("div", { class: "empty", data: { tour } }, empty);
  const sums = columns.filter((c) => c.sum);
  return h("div", { class: "table-wrap list", data: { tour } }, h("table", null,
    h("thead", null, h("tr", null, columns.map((c) => h("th", { class: c.text ? "text" : null, scope: "col" }, c.label)))),
    h("tbody", null, rows.map((r, i) => h("tr", {
      class: [onOpen && "clickable", rowClass && rowClass(r)], tabindex: onOpen ? 0 : null, data: { tour: rowTour ? rowTour(r, i) : null },
      on: onOpen ? { click: () => onOpen(r), keydown: (e) => { if (e.key === "Enter") onOpen(r); } } : {},
    }, columns.map((c) => {
      const v = c.fmt ? c.fmt(r[c.key], r) : r[c.key];
      return h("td", { class: [c.text && "text", c.cls && c.cls(r)] }, v === null || v === undefined ? "" : v);
    })))),
    footer && sums.length ? h("tfoot", null, h("tr", null, columns.map((c) => h("td", { class: c.text ? "text" : null }, c.sum ? c.sum(rows) : "")))) : null));
}

const STATE_COLORS = {
  quotation: "grey", sent: "blue", sale: "green", cancel: "red", draft: "grey", waiting: "orange", ready: "blue", done: "green",
  rfq: "grey", purchase: "green", posted: "green", not_paid: "orange", partial: "blue", paid: "green", open: "blue", won: "green", lost: "red",
  prospect: "grey", active: "green", at_risk: "orange", strategic: "purple", leverage: "green", bottleneck: "orange", non_critical: "grey",
  to_deliver: "orange", delivered: "green", to_invoice: "orange", invoiced: "green", to_receive: "orange", received: "green", to_bill: "orange", billed: "green", nothing: "grey",
  late: "red", on_time: "green", match: "green", mismatch: "red", to_bill_match: "grey",
};
export const STATE_LABEL = {
  quotation: "Quotation", sent: "Quotation sent", sale: "Sales order", cancel: "Cancelled", draft: "Draft", waiting: "Waiting", ready: "Ready", done: "Done",
  rfq: "RFQ", purchase: "Purchase order", posted: "Posted", not_paid: "Not paid", partial: "Partially paid", paid: "Paid", open: "Open", won: "Won", lost: "Lost",
  prospect: "Prospect", active: "Active", at_risk: "At risk", strategic: "Strategic", leverage: "Leverage", bottleneck: "Bottleneck", non_critical: "Non-critical",
  to_deliver: "To deliver", delivered: "Delivered", to_invoice: "To invoice", invoiced: "Invoiced", to_receive: "To receive", received: "Received", to_bill: "To bill", billed: "Billed", nothing: "—",
  match: "Match", mismatch: "Mismatch", to_bill_match: "To bill",
};
export function badge(state, label = null) {
  if (!state) return "";
  return h("span", { class: `badge badge-${STATE_COLORS[state] || "grey"}` }, label || t(STATE_LABEL[state] || state));
}

/** Status bar: action buttons left, the document's states right (current highlighted). */
export function statusBar({ actions = [], states = [], current = null }) {
  return h("div", { class: "statusbar" },
    h("div", { class: "sb-actions" }, actions),
    h("ol", { class: "sb-states", "aria-label": t("Status") }, states.map((s) => h("li", { class: s.key === current ? "current" : null, "aria-current": s.key === current ? "step" : null }, t(s.label)))));
}

/** Smart buttons: [{ icon, label, value, onClick, tour }] */
export function smartButtons(items) {
  return h("div", { class: "smart" }, items.filter(Boolean).map((s) => h("button", { type: "button", class: "smart-btn", data: { tour: s.tour }, on: { click: s.onClick }, disabled: !s.onClick },
    h("span", { class: "smart-icon", "aria-hidden": "true" }, s.icon), h("span", { class: "smart-text" }, h("b", null, s.value), h("span", null, s.label)))));
}

/** Two-column grid of label: value pairs. */
export function fieldGrid(pairs) {
  return h("div", { class: "fgrid" }, pairs.filter(Boolean).map(([label, value, opts = {}]) =>
    h("div", { class: ["fpair", opts.full && "full"], data: { tour: opts.tour } }, h("span", { class: "flabel" }, label), h("span", { class: "fvalue" }, value ?? ""))));
}

/** Notebook (tabs). tabs: [{ id, label, render() → Node, tour }] */
export function notebook(tabs, active, onSelect) {
  const cur = tabs.find((x) => x.id === active) || tabs[0];
  return h("div", { class: "notebook" },
    h("div", { class: "nb-tabs", role: "tablist" }, tabs.map((x) => h("button", { role: "tab", class: x.id === cur.id ? "active" : null, "aria-selected": x.id === cur.id ? "true" : "false", data: { tour: x.tour }, on: { click: () => onSelect(x.id) } }, x.label))),
    h("div", { class: "nb-body", role: "tabpanel" }, cur.render()));
}

// ── glossary: "In SAP / Oracle / Dynamics / Odoo this is called…" ─────────
export const GLOSSARY = {
  opportunity: { name: "Opportunity", what: { en: "A potential deal with a customer: expected revenue and probability, no product lines. Not a transaction yet.", es: "Un posible negocio con un cliente: ingreso esperado y probabilidad, sin líneas de producto. Todavía no es una transacción." }, sap: "Opportunity (SAP Sales Cloud / C4C)", oracle: "Opportunity (Oracle CX Sales)", d365: "Opportunity (Dynamics 365 Sales)", odoo: "Opportunity (CRM)" },
  quotation: { name: "Quotation", what: { en: "An offer with products, quantities and prices. Becomes a sales order when the customer accepts.", es: "Una oferta con productos, cantidades y precios. Se vuelve pedido de venta cuando el cliente acepta." }, sap: "Quotation (SD, VA21)", oracle: "Quote", d365: "Sales quotation", odoo: "Quotation" },
  sale_order: { name: "Sales order", what: { en: "The confirmed customer order: it reserves stock and creates the delivery.", es: "El pedido confirmado del cliente: reserva inventario y crea la entrega." }, sap: "Sales Order (SD, VA01)", oracle: "Sales Order (Order Management)", d365: "Sales order", odoo: "Sales Order" },
  picking_out: { name: "Delivery", what: { en: "Goods leaving the warehouse for a customer. Validating it decreases stock (goods issue).", es: "Mercancía que sale del almacén hacia un cliente. Validarla disminuye el inventario (salida de mercancía)." }, sap: "Outbound Delivery + Post Goods Issue (VL01N, mvt 601)", oracle: "Shipment (Pick Release / Ship Confirm)", d365: "Packing slip", odoo: "Delivery Order (WH/OUT)" },
  picking_in: { name: "Receipt", what: { en: "Goods arriving from a vendor. Validating it increases stock (goods receipt) and the PO's received quantity.", es: "Mercancía que llega de un proveedor. Validarla aumenta el inventario (entrada de mercancía) y la cantidad recibida de la OC." }, sap: "Goods Receipt (MIGO, mvt 101)", oracle: "Receipt (Receiving)", d365: "Product receipt", odoo: "Receipt (WH/IN)" },
  rfq: { name: "Request for quotation", what: { en: "A draft purchase: asks a vendor for price and lead time. Becomes a purchase order when confirmed.", es: "Una compra en borrador: pide precio y tiempo de entrega a un proveedor. Se vuelve orden de compra al confirmarla." }, sap: "RFQ (ME41)", oracle: "RFQ (Sourcing)", d365: "Request for quotation", odoo: "RFQ" },
  purchase_order: { name: "Purchase order", what: { en: "The commitment to buy from a vendor: creates the expected receipt.", es: "El compromiso de compra con un proveedor: crea la recepción esperada." }, sap: "Purchase Order (ME21N)", oracle: "Purchase Order", d365: "Purchase order", odoo: "Purchase Order" },
  invoice_out: { name: "Customer invoice", what: { en: "What the customer owes for delivered goods (accounts receivable).", es: "Lo que el cliente debe por la mercancía entregada (cuentas por cobrar)." }, sap: "Billing document (VF01)", oracle: "AR Transaction (Receivables)", d365: "Customer invoice", odoo: "Customer Invoice" },
  invoice_in: { name: "Vendor bill", what: { en: "What you owe a vendor (accounts payable). Checked against the PO and the receipt: three-way match.", es: "Lo que debes a un proveedor (cuentas por pagar). Se compara con la OC y la recepción: conciliación de tres vías." }, sap: "Logistics Invoice Verification (MIRO)", oracle: "AP Invoice (Payables)", d365: "Vendor invoice", odoo: "Vendor Bill" },
  payment: { name: "Payment", what: { en: "Money received from a customer or paid to a vendor; it settles an invoice.", es: "Dinero recibido de un cliente o pagado a un proveedor; liquida una factura." }, sap: "Incoming / outgoing payment (F-28 / F-53)", oracle: "Receipt / Payment", d365: "Customer / vendor payment journal", odoo: "Payment" },
  reorder_rule: { name: "Reorder rule (min/max)", what: { en: "(s, S) policy: when the forecast falls below min, order up to max.", es: "Política (s, S): cuando el pronóstico baja del mínimo, pedir hasta el máximo." }, sap: "MRP type VB — reorder point planning", oracle: "Min-max planning", d365: "Coverage group (Min./Max.)", odoo: "Reordering rule" },
  three_way: { name: "Three-way match", what: { en: "Pay a bill only if PO, receipt and bill agree on quantity and price.", es: "Pagar una factura solo si la OC, la recepción y la factura coinciden en cantidad y precio." }, sap: "GR-based invoice verification (MIRO)", oracle: "3-way match (Payables)", d365: "Three-way matching policy", odoo: "Bill matching / 3-way matching" },
  count: { name: "Physical inventory", what: { en: "Counting what is really on the shelf and posting the difference.", es: "Contar lo que realmente hay en el anaquel y registrar la diferencia." }, sap: "Physical inventory (MI01 / MI04 / MI07)", oracle: "Cycle count", d365: "Counting journal", odoo: "Physical Inventory" },
};
export function glossaryTip(key) {
  const g = GLOSSARY[key];
  if (!g) return null;
  return h("button", { type: "button", class: "gloss", "aria-label": t("In real ERPs"), title: t("In real ERPs"), on: { click: () => modal({
    title: t(g.name),
    body: h("div", null, h("p", null, tr(g.what)), h("table", { class: "gloss-table" }, h("tbody", null,
      [["SAP S/4HANA", g.sap], ["Oracle", g.oracle], ["Microsoft Dynamics 365", g.d365], ["Odoo", g.odoo]].map(([a, b]) => h("tr", null, h("th", { class: "text" }, a), h("td", { class: "text" }, b))))),
      h("p", { class: "muted small" }, t("Same idea, different names: the documents and their order are the same in every ERP."))),
  }) } }, "ⓘ");
}

/** A Plotly chart in a div (uses the site's theme colors). */
export function chart(data, layout = {}, { height = 300, tour = null } = {}) {
  const el = h("div", { class: "chart", style: { height: `${height}px` }, data: { tour } });
  requestAnimationFrame(() => {
    if (!el.isConnected || !globalThis.Plotly) return;
    globalThis.MG.plot(el, data, { margin: { l: 50, r: 16, t: 28, b: 44 }, height, showlegend: data.length > 1, legend: { orientation: "h", y: -0.2 }, ...layout });
  });
  return el;
}
export const PALETTE = ["#0f766e", "#2563eb", "#d97706", "#7c3aed", "#dc2626", "#059669", "#db2777", "#4b5563"];

export function kpiTile(label, value, { sub = null, tour = null, onClick = null, tone = null } = {}) {
  return h(onClick ? "button" : "div", { type: onClick ? "button" : null, class: ["tile", tone && `tile-${tone}`, onClick && "clickable"], data: { tour }, on: onClick ? { click: onClick } : {} },
    h("span", { class: "tile-label" }, label), h("b", { class: "tile-value" }, value), sub ? h("span", { class: "tile-sub" }, sub) : null);
}

export function section(title, ...kids) {
  return h("section", { class: "section" }, title ? h("h3", null, title) : null, kids);
}

export function sel(options, value, onChange, { tour = null, cls = null, id = null, label = null } = {}) {
  return h("select", { class: cls, id, "aria-label": label, data: { tour }, on: { change: (e) => onChange(e.target.value) } },
    options.map(([v, l]) => h("option", { value: v, selected: String(v) === String(value ?? "") }, l)));
}

export function numInput(value, onChange, { step = "any", min = null, tour = null, cls = "num-in", width = null, label = null, disabled = false } = {}) {
  return h("input", { type: "number", class: cls, value: value ?? "", step, min, disabled, "aria-label": label, style: width ? { width } : null, data: { tour }, on: { change: (e) => onChange(e.target.value) } });
}
