/* Purchase / SRM: RFQs and purchase orders, vendors, vendor prices,
 * compare vendors, Kraljic matrix, supplier scorecard, dashboard. */
import { h, act, notify, formDialog, confirmBox } from "../dom.js?v=dev";
import { t, tr } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtNum, fmtPct, toCents } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, importButton, listView, badge, statusBar, smartButtons, fieldGrid, notebook, glossaryTip, chart, kpiTile, PALETTE, section, sel } from "../components.js?v=dev";
import { numIn, moneyIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

const vendorOptions = (S) => S.all("SELECT id, code, name FROM partner WHERE is_vendor = 1 AND active = 1 ORDER BY name").map((p) => [p.id, `${p.name} (${p.code})`]);
const productOptions = (S) => S.all("SELECT id, code, name FROM product WHERE active = 1 AND can_purchase = 1 ORDER BY code").map((p) => [p.id, `[${p.code}] ${p.name}`]);

export async function newRFQ(ctx) {
  const S = ctx.S;
  const vendors = vendorOptions(S);
  if (!vendors.length) { notify(t("Create or import vendors first."), "error"); return; }
  const id = await formDialog(t("New request for quotation"), [{ key: "vendor_id", label: t("Vendor"), type: "select", options: vendors, tour: "rfq-vendor" }],
    { okLabel: t("Create"), onSubmit: (v) => D.createRFQ(S, { vendor_id: Number(v.vendor_id) }) });
  if (id) location.hash = `#/purchase/order/${id}`;
}

export function poList(ctx, m, q) {
  const S = ctx.S;
  const f = vs("po.filter", q.filter || "");
  const search = vs("po.search", "");
  const rows = S.all(`SELECT o.*, v.name AS vendor_name,
      (SELECT COALESCE(SUM(ROUND(l.qty * l.unit_price * (1 + l.tax_pct / 100.0))), 0) FROM purchase_line l WHERE l.order_id = o.id) AS total,
      (SELECT SUM(qty) FROM purchase_line WHERE order_id = o.id) AS q, (SELECT SUM(received_qty + rejected_qty) FROM purchase_line WHERE order_id = o.id) AS r,
      (SELECT SUM(received_qty) FROM purchase_line WHERE order_id = o.id) AS acc, (SELECT SUM(billed_qty) FROM purchase_line WHERE order_id = o.id) AS b
    FROM purchase_order o JOIN partner v ON v.id = o.vendor_id
    WHERE ${f === "rfq" ? "o.state IN ('rfq','sent')" : f === "po" ? "o.state = 'purchase'" : "1"} ORDER BY o.id DESC`)
    .filter((r) => !search || `${r.number} ${r.vendor_name}`.toLowerCase().includes(search.toLowerCase()));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Purchase orders") }], buttons: [btn(t("New"), () => newRFQ(ctx), { primary: true, tour: "btn-new-rfq" }), glossaryTip("rfq")],
      search: { value: search, onInput: (v) => { ctx.view["po.search"] = v; ctx.refresh(); } },
      extra: h("div", { class: "chips" }, [["", t("All")], ["rfq", t("RFQs")], ["po", t("Purchase orders")]].map(([k, l]) => h("button", { class: ["chip", f === k && "active"], on: { click: () => { ctx.view["po.filter"] = k; ctx.refresh(); } } }, l))) }),
    listView({
      tour: "po-list", rowTour: (r) => `po-${r.number}`,
      columns: [
        { key: "number", label: t("Reference"), text: true }, { key: "vendor_name", label: t("Vendor"), text: true }, { key: "order_date", label: t("Order date"), fmt: fmtDate },
        { key: "expected_date", label: t("Expected arrival"), fmt: fmtDate }, { key: "origin", label: t("Source"), text: true, fmt: (v) => t(v || "manual") },
        { key: "total", label: t("Total"), fmt: (v) => fmtMoney(v), sum: (rs) => fmtMoney(rs.reduce((s, r) => s + (r.state === "cancel" ? 0 : r.total), 0)) },
        { key: "state", label: t("Status"), fmt: (v) => badge(v) },
        { key: "r", label: t("Receipt"), fmt: (v, r) => (r.state !== "purchase" ? "" : badge(r.r >= r.q ? "received" : r.r > 0 ? "partial" : "to_receive")) },
        { key: "b", label: t("Bill"), fmt: (v, r) => (r.state !== "purchase" ? "" : badge(r.acc > r.b ? "to_bill" : r.b > 0 ? "billed" : "nothing")) },
      ],
      rows, onOpen: (r) => (location.hash = `#/purchase/order/${r.id}`), empty: t("No RFQ yet. Use Inventory → Replenishment, or click New."),
    }));
}

export function poForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const o = D.poDetail(S, id);
  ctx.doc = { type: "purchase_order", id };
  const editable = ["rfq", "sent"].includes(o.state);
  const tab = vs(`po.tab.${id}`, "lines");
  const receipts = o.pickings.filter((k) => k.state !== "cancel");
  const openReceipt = receipts.find((k) => k.state !== "done");
  const bills = o.bills.filter((b) => b.state !== "cancel");
  const states = [{ key: "rfq", label: "RFQ" }, { key: "sent", label: "RFQ sent" }, { key: "purchase", label: "Purchase order" }];
  if (o.state === "cancel") states.push({ key: "cancel", label: "Cancelled" });
  const createBill = () => act(() => { const b = D.createVendorBill(S, id); location.hash = `#/invoicing/invoice/${b}`; });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Purchase orders"), href: "#/purchase" }, { label: o.number }], buttons: [glossaryTip(o.state === "purchase" ? "purchase_order" : "rfq")] }),
    h("div", { class: "sheet" },
      statusBar({
        actions: [
          editable && o.state === "rfq" ? btn(t("Send by email"), () => act(() => D.sendRFQ(S, id), { ok: t("RFQ marked as sent") }), { tour: "btn-send-rfq" }) : null,
          editable ? btn(t("Confirm order"), () => act(() => { D.confirmPurchaseOrder(S, id); notify(t("Purchase order confirmed: a receipt is expected."), "success"); }), { primary: true, tour: "btn-confirm-po" }) : null,
          o.state === "purchase" && openReceipt ? btn(t("Receive products"), () => (location.hash = `#/inventory/picking/${openReceipt.id}`), { primary: !o.lines.some((l) => l.received_qty > l.billed_qty), tour: "btn-receive" }) : null,
          o.state === "purchase" && o.bill_status === "to_bill" ? btn(t("Create bill"), createBill, { primary: true, tour: "btn-create-bill" }) : null,
          o.state !== "cancel" && o.state !== "purchase" || (o.state === "purchase" && !receipts.some((k) => k.state === "done")) ? btn(t("Cancel"), async () => { if (await confirmBox(t("Cancel {n}?", { n: o.number }), { danger: true, ok: t("Cancel order") })) act(() => D.cancelPurchaseOrder(S, id)); }) : null,
        ],
        states, current: o.state,
      }),
      h("div", { class: "sheet-body" },
        smartButtons([
          { icon: "🚚", label: t("Receipt"), value: receipts.length, tour: "smart-receipt", onClick: receipts.length ? () => (location.hash = `#/inventory/picking/${(openReceipt || receipts[receipts.length - 1]).id}`) : null },
          { icon: "📄", label: t("Vendor bills"), value: bills.length, tour: "smart-bills", onClick: bills.length ? () => (location.hash = `#/invoicing/invoice/${bills[bills.length - 1].id}`) : null },
        ]),
        h("h1", { class: "doc-title" }, o.number),
        fieldGrid([
          [t("Vendor"), h("a", { href: `#/contacts/${o.vendor_id}` }, o.vendor_name)],
          [t("Order date"), fmtDate(o.order_date)],
          o.confirmed_at ? [t("Confirmed"), fmtDate(o.confirmed_at)] : null,
          o.expected_date ? [t("Expected arrival (vendor promise)"), fmtDate(o.expected_date)] : null,
          o.origin ? [t("Source"), t(o.origin)] : null,
          o.state === "purchase" ? [t("Receipt status"), badge(o.receipt_status)] : null,
          o.state === "purchase" ? [t("Billing status"), badge(o.bill_status)] : null,
          o.on_time !== null ? [t("Delivered on time?"), badge(o.on_time ? "on_time" : "late", o.on_time ? t("On time") : t("Late"))] : null,
        ]),
        notebook([
          { id: "lines", label: t("Products"), tour: "tab-po-lines", render: () => poLines(ctx, o, editable) },
          o.state === "purchase" ? { id: "match", label: t("Three-way match"), tour: "tab-match", render: () => matchTable(S, id) } : null,
          { id: "data", label: t("Data"), render: () => dataTab(S, "purchase_order", id) },
        ].filter(Boolean), tab, (x) => { ctx.view[`po.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "purchase_order", id)));
}

function poLines(ctx, o, editable) {
  const S = ctx.S;
  const addRow = () => {
    const prod = h("select", { data: { tour: "po-line-product" }, "aria-label": t("Product") }, h("option", { value: "" }, t("Add a product…")), productOptions(S).map(([v, l]) => h("option", { value: v }, l)));
    const qty = h("input", { type: "number", min: "0", step: "any", value: "1", class: "in num", "aria-label": t("Quantity"), data: { tour: "po-line-qty" } });
    const add = () => { if (!prod.value) { notify(t("Choose a product"), "error"); return; } act(() => D.addPurchaseLine(S, o.id, { product_id: Number(prod.value), qty: Number(qty.value) })); };
    return h("tr", { class: "add-row" }, h("td", { class: "text" }, prod), h("td", null, qty), h("td", { class: "text", colspan: 6 }, btn(t("Add line"), add, { small: true, tour: "btn-add-po-line" })));
  };
  const confirmed = o.state === "purchase";
  return h("div", null,
    h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "po-lines" } },
      h("thead", null, h("tr", null, h("th", { class: "text" }, t("Product")), h("th", null, t("Quantity")), confirmed ? [h("th", null, t("Received")), h("th", null, t("Rejected")), h("th", null, t("Billed"))] : h("th", null, t("Lead time")),
        h("th", null, t("Unit price")), h("th", null, t("Pricelist")), h("th", null, t("Subtotal")), editable ? h("th", null, "") : null)),
      h("tbody", null, o.lines.map((l) => h("tr", null,
        h("td", { class: "text" }, h("b", null, `[${l.code}] `), l.name),
        h("td", null, editable ? numIn(l.qty, (v) => D.updatePurchaseLine(S, l.id, { qty: v }), { min: 0, label: t("Quantity") }) : fmtNum(l.qty, 2)),
        confirmed ? [h("td", null, fmtNum(l.received_qty, 2)), h("td", { class: l.rejected_qty ? "neg" : null }, fmtNum(l.rejected_qty, 2)), h("td", null, fmtNum(l.billed_qty, 2))] : h("td", null, l.lead_time_days !== null ? t("{n} days", { n: l.lead_time_days }) : "—"),
        h("td", null, editable ? moneyIn(l.unit_price, (v) => D.updatePurchaseLine(S, l.id, { unit_price: v }), { label: t("Unit price") }) : fmtMoney(l.unit_price)),
        h("td", { class: "muted" }, l.list_price !== null ? fmtMoney(l.list_price) : "—"),
        h("td", null, fmtMoney(l.subtotal)),
        editable ? h("td", null, h("button", { class: "icon-btn", title: t("Remove line"), "aria-label": t("Remove line"), on: { click: () => act(() => D.deletePurchaseLine(S, l.id)) } }, "🗑")) : null)),
        editable ? addRow() : null))),
    h("div", { class: "totals" },
      h("div", null, h("span", null, t("Untaxed amount")), h("b", null, fmtMoney(o.amount_untaxed))),
      h("div", null, h("span", null, t("IVA (16 %)")), h("b", null, fmtMoney(o.amount_tax))),
      h("div", { class: "grand" }, h("span", null, t("Total")), h("b", null, fmtMoney(o.amount_total)))));
}

export function matchTable(S, poId) {
  const m = D.threeWayMatch(S, poId);
  return h("div", null,
    h("p", { class: "muted small" }, t("Three-way match: the bill (what the vendor asks) must agree with the purchase order (what you ordered, at what price) and the receipt (what really arrived and passed the quality check)."), " ", glossaryTip("three_way")),
    h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "match-table" } },
      h("thead", null, h("tr", null, [t("Product"), t("Ordered (PO)"), t("Received (accepted)"), t("Rejected"), t("Billed"), t("PO price"), t("Bill price"), t("Status")].map((x, i) => h("th", { class: i === 0 ? "text" : null }, x)))),
      h("tbody", null, m.rows.map((r) => h("tr", null,
        h("td", { class: "text" }, h("b", null, r.code), " ", r.name), h("td", null, fmtNum(r.ordered, 2)), h("td", null, fmtNum(r.received, 2)), h("td", null, fmtNum(r.rejected, 2)),
        h("td", { class: r.qty_ok ? null : "neg" }, fmtNum(r.billed, 2)), h("td", null, fmtMoney(r.po_price)), h("td", { class: r.price_ok ? null : "neg" }, r.bill_price === null ? "—" : fmtMoney(r.bill_price)),
        h("td", null, badge(r.status === "to_bill" ? "to_bill_match" : r.status))))))),
    h("p", null, m.ok ? h("span", { class: "ok" }, "✓ ", t("No mismatch")) : h("b", { class: "neg" }, "✗ ", t("Mismatch: payment of the bill is blocked."))));
}

export function vendors(ctx) {
  const S = ctx.S;
  const sc = Object.fromEntries(D.supplierScorecard(S).map((r) => [r.id, r]));
  const rows = S.all(`SELECT p.*, (SELECT COUNT(*) FROM vendor_price WHERE vendor_id = p.id) AS n_prices, t.name AS term FROM partner p LEFT JOIN payment_term t ON t.id = p.vendor_term_id WHERE p.is_vendor = 1 ORDER BY p.code`)
    .map((r) => ({ ...r, ...sc[r.id], id: r.id, name: r.name, code: r.code }));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Vendors") }], buttons: [btn(t("New"), () => (location.hash = "#/contacts/new?type=vendor"), { primary: true, tour: "btn-new-vendor" }), importButton(["suppliers"])] }),
    listView({
      tour: "vendors-list",
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Vendor"), text: true }, { key: "city", label: t("City"), text: true },
        { key: "term", label: t("Payment terms"), text: true }, { key: "n_prices", label: t("Prices") },
        { key: "quadrant", label: "Kraljic", fmt: (v) => (v ? badge(v) : h("span", { class: "muted" }, "—")) },
        { key: "on_time_pct", label: t("On time"), fmt: (v) => fmtPct(v) }, { key: "defect_rate", label: t("Defects"), fmt: (v) => fmtPct(v) },
        { key: "spend", label: t("Spend"), fmt: (v) => fmtMoney(v, { decimals: 0 }) },
      ],
      rows, onOpen: (r) => (location.hash = `#/contacts/${r.id}`), empty: t("No vendor yet. Click ⬆ Import to load them from your raw data."),
    }));
}

export function prices(ctx) {
  const S = ctx.S;
  const search = vs("vp.search", "");
  const rows = S.all(`SELECT vp.*, v.name AS vendor_name, v.code AS vendor_code, p.code, p.name AS product_name, p.cost FROM vendor_price vp JOIN partner v ON v.id = vp.vendor_id JOIN product p ON p.id = vp.product_id ORDER BY p.code, vp.price`)
    .filter((r) => !search || `${r.code} ${r.product_name} ${r.vendor_name}`.toLowerCase().includes(search.toLowerCase()));
  const edit = (r = null) => formDialog(r ? t("Edit vendor price") : t("New vendor price"), [
    { key: "vendor_id", label: t("Vendor"), type: "select", options: vendorOptions(S), value: r?.vendor_id },
    { key: "product_id", label: t("Product"), type: "select", options: productOptions(S), value: r?.product_id },
    { key: "price", label: t("Price (MXN, untaxed)"), type: "number", step: "0.01", min: 0, value: r ? r.price / 100 : "", required: true },
    { key: "min_qty", label: t("Minimum quantity"), type: "number", min: 0, value: r?.min_qty ?? 1 },
    { key: "lead_time_days", label: t("Lead time (days)"), type: "number", min: 0, step: 1, value: r?.lead_time_days ?? 7 },
  ], { tour: "vp-dialog", onSubmit: (v) => D.saveVendorPrice(S, { ...v, price: toCents(v.price) }, r?.id || null) });
  const orphans = S.all("SELECT code, name FROM product WHERE active = 1 AND can_purchase = 1 AND track_inventory = 1 AND id NOT IN (SELECT product_id FROM vendor_price) ORDER BY code");
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Vendor prices") }], buttons: [btn(t("New"), () => edit(), { primary: true, tour: "btn-new-price" }), importButton(["vendor_prices"])], search: { value: search, onInput: (v) => { ctx.view["vp.search"] = v; ctx.refresh(); } } }),
    orphans.length ? h("div", { class: "alert warn", data: { tour: "orphan-products" } }, t("Products without any vendor price (replenishment cannot order them): "), orphans.map((p) => p.code).join(", ")) : null,
    listView({
      tour: "prices-list",
      columns: [
        { key: "code", label: t("Product"), text: true, fmt: (v, r) => [h("b", null, v), " ", r.product_name] }, { key: "vendor_name", label: t("Vendor"), text: true },
        { key: "price", label: t("Price"), fmt: (v) => fmtMoney(v) }, { key: "cost", label: t("Product cost"), fmt: (v) => h("span", { class: "muted" }, fmtMoney(v)) },
        { key: "min_qty", label: t("Min qty"), fmt: (v) => fmtNum(v) }, { key: "lead_time_days", label: t("Lead time (days)") },
        { key: "id", label: "", fmt: (v, r) => h("div", { class: "row-actions" }, btn(t("Edit"), (e) => { e.stopPropagation(); edit(r); }, { small: true }),
          h("button", { class: "icon-btn", title: t("Delete"), "aria-label": t("Delete"), on: { click: async (e) => { e.stopPropagation(); if (await confirmBox(t("Delete this vendor price?"), { danger: true, ok: t("Delete") })) act(() => D.deleteVendorPrice(S, v)); } } }, "🗑")) },
      ],
      rows, empty: t("No vendor price yet. Click ⬆ Import to load your price list."),
    }));
}

export function compare(ctx, m, q) {
  const S = ctx.S;
  const prods = S.all("SELECT id, code, name FROM product WHERE id IN (SELECT product_id FROM vendor_price) ORDER BY code");
  if (!prods.length) return h("div", null, controlPanel({ crumbs: [{ label: t("Compare vendors") }] }), h("div", { class: "empty" }, t("No vendor price yet.")));
  const pid = Number(vs("cmp.pid", Number(q.product) || prods[0].id));
  const qty = Number(vs("cmp.qty", 10));
  const sc = Object.fromEntries(D.supplierScorecard(S).map((r) => [r.id, r]));
  const offers = D.vendorPricesFor(S, pid).map((r) => ({ ...r, ...sc[r.vendor_id], id: r.id, valid: r.min_qty <= qty, total: Math.round(r.price * Math.max(qty, r.min_qty)) }));
  const choice = D.chooseVendor(S, pid, qty);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Compare vendors") }] }),
    h("div", { class: "row filters" },
      h("label", null, t("Product"), " ", sel(prods.map((p) => [p.id, `[${p.code}] ${p.name}`]), pid, (v) => { ctx.view["cmp.pid"] = Number(v); ctx.refresh(); }, { tour: "cmp-product", label: t("Product") })),
      h("label", null, t("Quantity"), " ", h("input", { type: "number", min: 1, value: qty, class: "in num", "aria-label": t("Quantity"), data: { tour: "cmp-qty" }, on: { change: (e) => { ctx.view["cmp.qty"] = Number(e.target.value) || 1; ctx.refresh(); } } }))),
    listView({
      tour: "cmp-table", rowClass: (r) => (choice && r.id === choice.vp.id ? "chosen" : !r.valid ? "muted" : null),
      columns: [
        { key: "vendor_name", label: t("Vendor"), text: true, fmt: (v, r) => [choice && r.id === choice.vp.id ? "★ " : "", v] },
        { key: "price", label: t("Unit price"), fmt: (v) => fmtMoney(v) }, { key: "min_qty", label: t("Min qty"), fmt: (v, r) => h("span", { class: r.valid ? null : "neg" }, fmtNum(v)) },
        { key: "total", label: t("Total for this quantity"), fmt: (v) => fmtMoney(v) }, { key: "lead_time_days", label: t("Lead time (days)") },
        { key: "on_time_pct", label: t("On time (history)"), fmt: (v) => fmtPct(v) }, { key: "defect_rate", label: t("Defects (history)"), fmt: (v) => fmtPct(v) },
        { key: "quality_score", label: t("Score"), fmt: (v) => (v === null || v === undefined ? "—" : fmtNum(v, 0)) },
        { key: "quadrant", label: "Kraljic", fmt: (v) => (v ? badge(v) : "—") },
      ],
      rows: offers,
    }),
    choice ? h("div", { class: "teach" }, "🤖 ", t("Replenishment would choose: "), h("b", null, choice.vp.vendor_name), ". ", choice.reason) : null,
    h("p", { class: "muted small" }, t("The system picks the cheapest valid price (tie → shorter lead time). It does not look at reliability or quality: that is your job as a buyer (SRM). History columns fill in after receipts.")));
}

export function kraljic(ctx) {
  const S = ctx.S;
  const vendors = S.all("SELECT * FROM partner WHERE is_vendor = 1 ORDER BY code");
  const totals = Object.fromEntries(D.supplierScorecard(S).map((r) => [r.id, r]));
  const quad = (q) => vendors.filter((v) => D.kraljicQuadrant(v) === q);
  const box = (q) => h("div", { class: `kq kq-${q}`, data: { tour: `kq-${q}` } },
    h("h3", null, t(D.KRALJIC[q].label)), h("p", { class: "muted small" }, t(D.KRALJIC[q].advice)),
    h("ul", null, quad(q).map((v) => h("li", null, h("a", { href: `#/contacts/${v.id}` }, v.name), h("span", { class: "muted small" }, ` (${t("impact")} ${v.kraljic_impact}, ${t("risk")} ${v.kraljic_risk}) · ${fmtMoney(totals[v.id]?.planned_spend || 0, { decimals: 0 })}`)))));
  const unscored = vendors.filter((v) => !D.kraljicQuadrant(v));
  const pts = vendors.filter((v) => D.kraljicQuadrant(v));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Kraljic matrix") }] }),
    h("p", { class: "muted" }, t("Profit impact (1–5) and supply risk (1–5) are scores you give each vendor in the Suppliers sheet or on the vendor form. ≥ 3 counts as high.")),
    h("div", { class: "kraljic" },
      h("div", { class: "kaxis-y" }, t("Profit impact →")),
      h("div", { class: "kgrid" }, box("leverage"), box("strategic"), box("non_critical"), box("bottleneck")),
      h("div", { class: "kaxis-x" }, t("Supply risk →"))),
    unscored.length ? h("div", { class: "alert warn" }, t("Not scored yet: "), unscored.map((v) => v.name).join(", ")) : null,
    pts.length ? section(t("Scatter (bubble = planned spend)"), chart([{ type: "scatter", mode: "markers+text", x: pts.map((v) => v.kraljic_risk), y: pts.map((v) => v.kraljic_impact), text: pts.map((v) => v.code), textposition: "top center",
      marker: { size: pts.map((v) => 14 + Math.sqrt((totals[v.id]?.planned_spend || 0) / 100) / 15), color: pts.map((v) => ({ strategic: PALETTE[3], leverage: PALETTE[5], bottleneck: PALETTE[2], non_critical: PALETTE[7] })[D.kraljicQuadrant(v)]), opacity: 0.75 } }],
      { xaxis: { title: { text: t("Supply risk") }, range: [0.5, 5.5], dtick: 1 }, yaxis: { title: { text: t("Profit impact") }, range: [0.5, 5.5], dtick: 1 },
        shapes: [{ type: "line", x0: 2.5, x1: 2.5, y0: 0.5, y1: 5.5, line: { dash: "dot", color: "#888" } }, { type: "line", y0: 2.5, y1: 2.5, x0: 0.5, x1: 5.5, line: { dash: "dot", color: "#888" } }] }, { height: 380 })) : null);
}

export function scorecard(ctx) {
  const S = ctx.S;
  const tot = D.supplierTotals(S);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Supplier scorecard") }] }),
    h("div", { class: "tiles" }, tot.list.map((k) => kpiTile(t(k.label), D.fmtKpi(k)))),
    listView({
      tour: "scorecard",
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Vendor"), text: true }, { key: "quadrant", label: "Kraljic", fmt: (v) => (v ? badge(v) : "—") },
        { key: "receipts", label: t("Receipts") }, { key: "on_time_pct", label: t("On time %"), fmt: (v) => fmtPct(v) },
        { key: "defect_rate", label: t("Defect rate"), fmt: (v) => fmtPct(v) },
        { key: "avg_lead_time", label: t("Avg lead time (d)"), fmt: (v) => fmtNum(v, 1) }, { key: "lead_time_sd", label: t("Lead time SD"), fmt: (v) => fmtNum(v, 1) },
        { key: "price_variance", label: t("Price variance"), fmt: (v) => fmtPct(v) }, { key: "spend", label: t("Spend"), fmt: (v) => fmtMoney(v, { decimals: 0 }) },
        { key: "quality_score", label: t("Score"), fmt: (v) => (v === null ? "—" : h("b", null, fmtNum(v, 0))) },
      ],
      rows: tot.rows, onOpen: (r) => (location.hash = `#/contacts/${r.id}`),
    }),
    section(t("Formulas"), h("ul", { class: "formulas" }, Object.values(D.SCORECARD_FORMULAS).map((f) => h("li", null, h("code", null, t(f)))))));
}

export function purchaseDashboard(ctx) {
  const S = ctx.S;
  const tot = D.supplierTotals(S);
  const spend = tot.rows.filter((r) => r.planned_spend > 0);
  const monthly = S.all(`SELECT strftime('%Y-W%W', o.confirmed_at) AS wk, SUM(l.qty * l.unit_price) / 100.0 AS v FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id WHERE o.state = 'purchase' GROUP BY wk ORDER BY wk`);
  const open = S.get("SELECT COUNT(*) AS n FROM purchase_order WHERE state IN ('rfq','sent')");
  const late = S.val("SELECT COUNT(*) FROM picking WHERE type = 'in' AND state = 'ready' AND scheduled_date < ?", [S.today()]) || 0;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Purchase dashboard") }] }),
    h("div", { class: "tiles" }, kpiTile(t("RFQs to confirm"), open.n), kpiTile(t("Late receipts"), late, { tone: late ? "bad" : null }), tot.list.map((k) => kpiTile(t(k.label), D.fmtKpi(k)))),
    h("div", { class: "charts2" },
      section(t("Spend by vendor (ordered, untaxed)"), spend.length ? chart([{ type: "pie", labels: spend.map((r) => r.name), values: spend.map((r) => r.planned_spend / 100), hole: 0.45, marker: { colors: PALETTE } }]) : h("p", { class: "muted" }, t("No purchase yet."))),
      section(t("Purchases per week (MXN)"), monthly.length ? chart([{ type: "bar", x: monthly.map((r) => r.wk), y: monthly.map((r) => r.v), marker: { color: PALETTE[2] } }]) : h("p", { class: "muted" }, "—")),
      section(t("On time vs defects by vendor"), tot.rows.some((r) => r.receipts) ? chart([
        { type: "bar", name: t("On time %"), x: tot.rows.map((r) => r.code), y: tot.rows.map((r) => (r.on_time_pct ?? 0) * 100), marker: { color: PALETTE[0] } },
        { type: "bar", name: t("Defect %"), x: tot.rows.map((r) => r.code), y: tot.rows.map((r) => (r.defect_rate ?? 0) * 100), marker: { color: PALETTE[4] } }], { barmode: "group" }) : h("p", { class: "muted" }, t("No receipt yet.")))));
}
