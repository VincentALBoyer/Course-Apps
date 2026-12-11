/* Products: list, form with three views (sales, purchasing, inventory —
 * three departments filling one master record), data quality. */
import { h, act, notify, formDialog } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtNum, fmtPct, toCents } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, importButton, listView, badge, smartButtons, fieldGrid, notebook, kpiTile, section } from "../components.js?v=dev";
import { textIn, numIn, moneyIn, selectIn, checkIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

const viewDots = (r) => h("span", { class: "views", title: t("Sales · Purchasing · Inventory views") },
  ["view_sales", "view_purchase", "view_inventory"].map((k, i) => h("span", { class: ["vdot", r[k] && "on"], "aria-label": `${["S", "P", "I"][i]}: ${r[k] ? t("yes") : t("no")}` }, ["S", "P", "I"][i])));

export async function newProduct(ctx) {
  const S = ctx.S;
  const n = S.val("SELECT COUNT(*) FROM product") || 0;
  const id = await formDialog(t("New product"), [
    { key: "code", label: t("Internal reference (code)"), required: true, value: `P${String(n + 1).padStart(3, "0")}`, tour: "prod-code" },
    { key: "name", label: t("Name"), required: true, tour: "prod-name" },
    { key: "category", label: t("Category") },
    { key: "uom", label: t("Unit of measure"), value: "Units" },
    { key: "sale_price", label: t("Sales price (MXN)"), type: "number", step: "0.01", min: 0, value: "", tour: "prod-price" },
  ], { tour: "prod-dialog", intro: t("Sales creates the product with a price. Purchasing adds the cost and vendors, Inventory the stock rules: open its tabs afterwards."),
    onSubmit: (v) => D.saveProduct(S, { ...v, sale_price: toCents(v.sale_price || 0), can_sell: 1, can_purchase: 1, track_inventory: 1 }, null, "sales") });
  if (id) location.hash = `#/products/${id}`;
}

export function productList(ctx) {
  const S = ctx.S;
  const search = vs("pr.search", "");
  const rows = S.all(`SELECT p.*, COALESCE(q.on_hand, 0) AS on_hand, (SELECT COUNT(*) FROM vendor_price WHERE product_id = p.id) AS n_vendors FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id ORDER BY p.active DESC, p.code`)
    .filter((r) => !search || `${r.code} ${r.name} ${r.category || ""}`.toLowerCase().includes(search.toLowerCase()));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Products") }], buttons: [btn(t("New"), () => newProduct(ctx), { primary: true, tour: "btn-new-product" }), importButton(["products_sales", "products_purchase", "products_inventory"])],
      search: { value: search, onInput: (v) => { ctx.view["pr.search"] = v; ctx.refresh(); } } }),
    listView({
      tour: "products-list", rowTour: (r) => `prod-${r.code}`, rowClass: (r) => (r.active ? null : "muted"),
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Name"), text: true }, { key: "category", label: t("Category"), text: true },
        { key: "sale_price", label: t("Sales price"), fmt: (v) => fmtMoney(v) }, { key: "cost", label: t("Cost"), fmt: (v, r) => h("span", { class: r.cost > r.sale_price && r.sale_price > 0 ? "neg" : null }, fmtMoney(v)) },
        { key: "on_hand", label: t("On hand"), fmt: (v, r) => (r.track_inventory ? fmtNum(v) : h("span", { class: "muted" }, t("service"))) },
        { key: "n_vendors", label: t("Vendors") }, { key: "view_sales", label: t("Views"), text: true, fmt: (v, r) => viewDots(r) },
        { key: "source", label: t("Source"), text: true, fmt: (v) => t(v) },
      ],
      rows, onOpen: (r) => (location.hash = `#/products/${r.id}`), empty: t("No product yet. Click ⬆ Import (template + your raw data) or New."),
    }));
}

export function productForm(ctx, m, q) {
  const S = ctx.S;
  const id = Number(m[1]);
  const p = S.get("SELECT p.*, COALESCE(q.on_hand, 0) AS on_hand FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id WHERE p.id = ?", [id]);
  if (!p) return h("div", { class: "empty" }, t("Product not found."));
  ctx.doc = { type: "product", id };
  const sv = (k, view = null) => (v) => D.saveProduct(S, { [k]: v }, id, view);
  const tab = vs(`pr.tab.${id}`, q.tab || "sales");
  const forecast = D.forecastQty(S, id);
  const rule = S.get("SELECT * FROM reorder_rule WHERE product_id = ?", [id]);
  const prices = D.vendorPricesFor(S, id);
  const sold = S.val("SELECT COALESCE(SUM(l.qty), 0) FROM sale_line l JOIN sale_order o ON o.id = l.order_id WHERE l.product_id = ? AND o.state = 'sale'", [id]);
  const warn = D.productWarnings(p);
  const vendors = S.all("SELECT id, name FROM partner WHERE is_vendor = 1 AND active = 1 ORDER BY name").map((v) => [v.id, v.name]);
  const addPrice = () => formDialog(t("Add a vendor price"), [
    { key: "vendor_id", label: t("Vendor"), type: "select", options: vendors },
    { key: "price", label: t("Price (MXN)"), type: "number", step: "0.01", min: 0, required: true, value: p.cost ? p.cost / 100 : "" },
    { key: "min_qty", label: t("Minimum quantity"), type: "number", min: 0, value: 1 },
    { key: "lead_time_days", label: t("Lead time (days)"), type: "number", min: 0, step: 1, value: 7 },
  ], { tour: "vp-dialog", onSubmit: (v) => D.saveVendorPrice(S, { ...v, product_id: id, price: toCents(v.price) }) });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Products"), href: "#/products" }, { label: `[${p.code}] ${p.name}` }] }),
    h("div", { class: "sheet" }, h("div", { class: "sheet-body" },
      smartButtons([
        { icon: "📦", label: t("On hand"), value: fmtNum(p.on_hand), onClick: () => (location.hash = "#/inventory") },
        { icon: "📈", label: t("Forecast"), value: fmtNum(forecast), onClick: () => (location.hash = "#/inventory/replenishment") },
        { icon: "🧾", label: t("Sold"), value: fmtNum(sold), onClick: () => (location.hash = "#/sales/dashboard") },
        { icon: "🛒", label: t("Vendors"), value: prices.length, onClick: () => { ctx.view[`pr.tab.${id}`] = "purchase"; ctx.refresh(); } },
      ]),
      !p.active ? h("div", { class: "ribbon ribbon-lost" }, t("ARCHIVED")) : null,
      h("h1", { class: "doc-title" }, textIn(p.name, sv("name"), { cls: "in title", label: t("Name") })),
      h("div", { class: "row" }, viewDots(p), h("span", { class: "muted small" }, " ", t("Each department completes its own view of the same product record."))),
      warn.map((w) => h("div", { class: "alert warn" }, w)),
      fieldGrid([
        [t("Internal reference"), textIn(p.code, sv("code"), { label: t("Code") })],
        [t("Category"), textIn(p.category, sv("category"), { label: t("Category") })],
        [t("Unit of measure"), textIn(p.uom, sv("uom"), { label: t("Unit of measure") })],
        [t("Active"), checkIn(p.active, sv("active"), { label: t("Active") })],
      ]),
      notebook([
        { id: "sales", label: [t("Sales"), p.view_sales ? " ✓" : ""], tour: "tab-sales-view", render: () => fieldGrid([
          [t("Can be sold"), checkIn(p.can_sell, sv("can_sell", "sales"))],
          [t("Sales price"), moneyIn(p.sale_price, sv("sale_price", "sales"), { tour: "prod-sale-price" })],
          [t("Demand weight (simulation)"), numIn(p.demand_weight, sv("demand_weight", "sales"), { min: 0, step: "0.1" })],
          [t("Margin at this price"), p.sale_price ? `${fmtMoney(p.sale_price - p.cost)} (${fmtPct(p.sale_price ? (p.sale_price - p.cost) / p.sale_price : null)})` : "—"],
          !p.view_sales ? [h("span"), btn(t("Mark the sales view as complete"), () => act(() => D.saveProduct(S, {}, id, "sales")), { small: true })] : null,
        ]) },
        { id: "purchase", label: [t("Purchasing"), p.view_purchase ? " ✓" : ""], tour: "tab-purchase-view", render: () => h("div", null, fieldGrid([
          [t("Can be purchased"), checkIn(p.can_purchase, sv("can_purchase", "purchase"))],
          [t("Cost"), moneyIn(p.cost, sv("cost", "purchase"), { tour: "prod-cost" })],
        ]), h("h3", null, t("Vendors")), listView({
          columns: [{ key: "vendor_name", label: t("Vendor"), text: true }, { key: "price", label: t("Price"), fmt: (v) => fmtMoney(v) }, { key: "min_qty", label: t("Min qty") }, { key: "lead_time_days", label: t("Lead time (days)") },
            { key: "id", label: "", fmt: (v) => h("button", { class: "icon-btn", "aria-label": t("Delete"), title: t("Delete"), on: { click: () => act(() => D.deleteVendorPrice(S, v)) } }, "🗑") }],
          rows: prices, empty: t("No vendor yet: replenishment cannot order this product."),
        }), btn(t("Add a vendor price"), addPrice, { small: true, tour: "btn-add-vendor-price" })) },
        { id: "inventory", label: [t("Inventory"), p.view_inventory ? " ✓" : ""], tour: "tab-inventory-view", render: () => h("div", null, fieldGrid([
          [t("Track inventory"), checkIn(p.track_inventory, sv("track_inventory", "inventory"))],
          [t("Costing method"), selectIn([["standard", t("Standard price")], ["average", t("Average cost")]], p.cost_method, sv("cost_method", "inventory"))],
          [t("On hand"), fmtNum(p.on_hand)], [t("Forecast"), fmtNum(forecast)],
          [t("Reorder rule"), rule ? `min ${fmtNum(rule.min_qty)} / max ${fmtNum(rule.max_qty)}${rule.auto ? " (auto)" : ""}` : h("a", { href: "#/inventory/rules" }, t("none — create one"))],
          !p.view_inventory ? [h("span"), btn(t("Mark the inventory view as complete"), () => act(() => D.saveProduct(S, {}, id, "inventory")), { small: true })] : null,
        ]), h("h3", null, t("Stock moves")), listView({
          columns: [{ key: "done_date", label: t("Date"), fmt: fmtDate }, { key: "number", label: t("Reference"), text: true }, { key: "partner", label: t("Contact"), text: true },
            { key: "done_qty", label: t("Quantity"), fmt: (v, r) => h("span", { class: r.type === "in" ? "ok" : "neg" }, `${r.type === "in" ? "+" : "−"}${fmtNum(r.type === "in" ? v - r.rejected_qty : v)}`) }],
          rows: D.productMoves(S, id).reverse(), empty: t("No move yet."),
        })) },
        { id: "data", label: t("Data"), render: () => dataTab(S, "product", id) },
      ], tab, (x) => { ctx.view[`pr.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "product", id)));
}

export function quality(ctx) {
  const S = ctx.S;
  const dq = D.dataQuality(S);
  const open = vs("dq.open", null);
  const href = (i) => (i.type === "product" ? `#/products/${i.id}` : `#/contacts/${i.id}`);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Data quality") }] }),
    h("div", { class: "tiles" }, kpiTile(t("Data-quality score"), `${dq.score} / 100`, { tone: dq.score >= D.DQ_TARGET ? "good" : dq.score >= 70 ? "warn" : "bad", sub: t("{p} of {n} checks pass", { p: dq.pass, n: dq.total }), tour: "dq-score" })),
    h("p", { class: "muted small" }, t("Bad master data breaks the processes later: a product without a vendor cannot be replenished, a wrong email loses a customer. The ERP set-up checkpoint needs a score ≥ 95.")),
    h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "dq-table" } },
      h("thead", null, h("tr", null, h("th", { class: "text" }, t("Check")), h("th", null, t("Pass")), h("th", null, t("Issues")), h("th", { class: "text" }, t("Where to fix")))),
      h("tbody", null, dq.checks.map((c) => [
        h("tr", { class: c.issues.length ? "clickable" : null, on: { click: () => { ctx.view["dq.open"] = open === c.id ? null : c.id; ctx.refresh(); } } },
          h("td", { class: "text" }, c.issues.length ? (open === c.id ? "▾ " : "▸ ") : "✓ ", t(c.label)), h("td", null, `${c.pass}/${c.total}`),
          h("td", { class: c.issues.length ? "neg" : "ok" }, c.issues.length), h("td", { class: "text muted" }, t(c.fix))),
        open === c.id ? h("tr", null, h("td", { colspan: 4, class: "text" }, h("ul", null, c.issues.map((i) => h("li", null, h("a", { href: href(i) }, `${i.code} ${i.name}`), " — ", t(i.message)))))) : null,
      ])))));
}
