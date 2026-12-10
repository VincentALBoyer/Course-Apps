/* Sales: quotations and sales orders (list, form with lines), dashboard. */
import { h, act, notify, formDialog, confirmBox } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtPct, fmtNum, toCents } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, badge, statusBar, smartButtons, fieldGrid, notebook, glossaryTip, chart, kpiTile, PALETTE, section } from "../components.js?v=dev";
import { numIn, moneyIn, selectIn, dateIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

const productOptions = (S, where = "can_sell = 1") => S.all(`SELECT id, code, name FROM product WHERE active = 1 AND ${where} ORDER BY code`).map((p) => [p.id, `[${p.code}] ${p.name}`]);

export async function newQuotation(ctx) {
  const S = ctx.S;
  const custs = S.all("SELECT id, code, name FROM partner WHERE is_customer = 1 AND active = 1 ORDER BY name").map((p) => [p.id, `${p.name} (${p.code})`]);
  if (!custs.length) { notify(t("Create or import customers first."), "error"); return; }
  const id = await formDialog(t("New quotation"), [{ key: "partner_id", label: t("Customer"), type: "select", options: custs, tour: "q-customer" }],
    { okLabel: t("Create"), tour: "q-dialog", onSubmit: (v) => D.createQuotation(S, { partner_id: Number(v.partner_id) }) });
  if (id) location.hash = `#/sales/order/${id}`;
}

export function salesList(ctx, m, q) {
  const S = ctx.S;
  const filter = q.filter || "";
  const search = vs("sales.search", "");
  const where = [];
  const args = [];
  if (filter === "quotations") where.push("o.state IN ('quotation','sent')");
  if (filter === "orders") where.push("o.state = 'sale'");
  if (q.opportunity) { where.push("o.opportunity_id = ?"); args.push(Number(q.opportunity)); }
  if (q.partner) { where.push("o.partner_id = ?"); args.push(Number(q.partner)); }
  const rows = S.all(`SELECT o.*, p.name AS partner_name,
      (SELECT COALESCE(SUM(ROUND(l.qty * l.unit_price * (1 - l.discount_pct / 100.0) * (1 + l.tax_pct / 100.0))), 0) FROM sale_line l WHERE l.order_id = o.id) AS total,
      (SELECT SUM(qty) FROM sale_line WHERE order_id = o.id) AS q, (SELECT SUM(delivered_qty) FROM sale_line WHERE order_id = o.id) AS d, (SELECT SUM(invoiced_qty) FROM sale_line WHERE order_id = o.id) AS i
    FROM sale_order o JOIN partner p ON p.id = o.partner_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY o.id DESC`, args)
    .filter((r) => !search || `${r.number} ${r.partner_name}`.toLowerCase().includes(search.toLowerCase()));
  const title = filter === "quotations" ? t("Quotations") : filter === "orders" ? t("Sales orders") : t("Quotations & orders");
  return h("div", null,
    controlPanel({ crumbs: [{ label: title }], buttons: [btn(t("New"), () => newQuotation(ctx), { primary: true, tour: "btn-new-quotation" }), glossaryTip("quotation")],
      search: { value: search, onInput: (v) => { ctx.view["sales.search"] = v; ctx.refresh(); } } }),
    listView({
      tour: "sales-list", rowTour: (r) => `so-${r.number}`,
      columns: [
        { key: "number", label: t("Number"), text: true }, { key: "order_date", label: t("Date"), fmt: fmtDate }, { key: "partner_name", label: t("Customer"), text: true },
        { key: "commitment_date", label: t("Delivery promised"), fmt: fmtDate }, { key: "origin", label: t("Source"), text: true, fmt: (v) => t(v || "manual") },
        { key: "total", label: t("Total"), fmt: (v) => fmtMoney(v), sum: (rs) => fmtMoney(rs.reduce((s, r) => s + (r.state === "cancel" ? 0 : r.total), 0)) },
        { key: "state", label: t("Status"), fmt: (v) => badge(v) },
        { key: "d", label: t("Delivery"), fmt: (v, r) => (r.state !== "sale" ? "" : badge(r.d >= r.q ? "delivered" : r.d > 0 ? "partial" : "to_deliver")) },
        { key: "i", label: t("Invoice"), fmt: (v, r) => (r.state !== "sale" ? "" : badge(r.i >= r.q ? "invoiced" : r.i < r.d ? "to_invoice" : r.i > 0 ? "partial" : "nothing")) },
      ],
      rows, onOpen: (r) => (location.hash = `#/sales/order/${r.id}`), empty: t("No quotation yet. Click New, or create one from a CRM opportunity."),
    }));
}

export function orderForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const o = D.orderDetail(S, id);
  ctx.doc = { type: "sale_order", id };
  const editable = ["quotation", "sent"].includes(o.state);
  const tab = vs(`so.tab.${id}`, "lines");
  const confirm = async () => {
    let markWon = true;
    if (o.opportunity_id) {
      const op = S.get("SELECT status, name FROM opportunity WHERE id = ?", [o.opportunity_id]);
      if (op && op.status === "open") markWon = await confirmBox(t("This quotation comes from the opportunity \"{n}\". Mark the opportunity as won?", { n: op.name }), { ok: t("Yes, mark it won"), cancel: t("No, keep it open"), title: t("Confirm the order") });
    }
    act(() => {
      const r = D.confirmSalesOrder(S, id, { markWon });
      const k = r.picking ? S.get("SELECT SUM(reserved_qty) AS r, SUM(demand_qty) AS d FROM move WHERE picking_id = ?", [r.picking.id]) : null;
      notify(k && k.r < k.d ? t("Order confirmed. Not enough free stock: the delivery waits. Check Inventory → Replenishment.") : t("Order confirmed: delivery created and stock reserved."), k && k.r < k.d ? "warn" : "success", 7000);
    });
  };
  const cancel = async () => { if (await confirmBox(t("Cancel {n}? Open deliveries are cancelled and reserved stock is released.", { n: o.number }), { danger: true, ok: t("Cancel order") })) act(() => D.cancelSalesOrder(S, id)); };
  const invoice = () => act(() => { const inv = D.createCustomerInvoice(S, id); location.hash = `#/invoicing/invoice/${inv}`; });
  const stateList = [{ key: "quotation", label: "Quotation" }, { key: "sent", label: "Quotation sent" }, { key: "sale", label: "Sales order" }];
  if (o.state === "cancel") stateList.push({ key: "cancel", label: "Cancelled" });
  const delivery = o.pickings.filter((k) => k.state !== "cancel");
  return h("div", null,
    controlPanel({ crumbs: [{ label: o.state === "sale" ? t("Sales orders") : t("Quotations"), href: o.state === "sale" ? "#/sales?filter=orders" : "#/sales?filter=quotations" }, { label: o.number }], buttons: [glossaryTip(o.state === "sale" ? "sale_order" : "quotation")] }),
    h("div", { class: "sheet" },
      statusBar({
        actions: [
          editable ? btn(t("Send by email"), () => act(() => D.sendQuotation(S, id), { ok: t("Quotation marked as sent") }), { primary: o.state === "quotation", tour: "btn-send" }) : null,
          editable ? btn(t("Confirm"), confirm, { primary: o.state === "sent", tour: "btn-confirm" }) : null,
          o.state === "sale" && o.invoice_status === "to_invoice" ? btn(t("Create invoice"), invoice, { primary: true, tour: "btn-create-invoice" }) : null,
          o.state !== "cancel" ? btn(t("Cancel"), cancel, { tour: "btn-cancel-order" }) : btn(t("Set to quotation"), () => act(() => D.resetToQuotation(S, id))),
        ],
        states: stateList, current: o.state,
      }),
      h("div", { class: "sheet-body" },
        smartButtons([
          { icon: "🚚", label: t("Delivery"), value: delivery.length, tour: "smart-delivery", onClick: delivery.length ? () => (location.hash = delivery.length === 1 ? `#/inventory/picking/${delivery[0].id}` : `#/inventory/transfers?origin=sale_order:${id}`) : null },
          { icon: "💰", label: t("Invoices"), value: o.invoices.filter((x) => x.state !== "cancel").length, tour: "smart-invoices", onClick: o.invoices.length ? () => (location.hash = `#/invoicing/invoice/${o.invoices[o.invoices.length - 1].id}`) : null },
          o.opportunity_id ? { icon: "🤝", label: t("Opportunity"), value: "1", onClick: () => (location.hash = `#/crm/opportunity/${o.opportunity_id}`) } : null,
        ]),
        h("h1", { class: "doc-title" }, o.number),
        fieldGrid([
          [t("Customer"), h("a", { href: `#/contacts/${o.partner_id}` }, o.partner_name)],
          [t("Order date"), fmtDate(o.order_date)],
          [t("Delivery promised"), editable ? dateIn(o.commitment_date, (v) => { S.tx(() => S.update("sale_order", id, { commitment_date: v })); }) : fmtDate(o.commitment_date)],
          [t("Payment terms"), o.term_name || t("Default (30 days)")],
          o.opportunity_name ? [t("Opportunity"), o.opportunity_name] : null,
          o.state === "sale" ? [t("Delivery status"), badge(o.delivery_status)] : null,
          o.state === "sale" ? [t("Invoice status"), badge(o.invoice_status)] : null,
          o.origin && o.origin !== "manual" ? [t("Source"), t(o.origin)] : null,
        ]),
        notebook([
          { id: "lines", label: t("Order lines"), tour: "tab-lines", render: () => lines(ctx, o, editable) },
          { id: "data", label: t("Data"), render: () => dataTab(S, "sale_order", id) },
        ], tab, (x) => { ctx.view[`so.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "sale_order", id)));
}

function lines(ctx, o, editable) {
  const S = ctx.S;
  const avail = (l) => {
    if (o.state !== "quotation" && o.state !== "sent") return null;
    if (!l.track_inventory) return h("span", { class: "muted small" }, t("service"));
    const ok = l.qty <= l.free;
    return h("span", { class: ["avail", ok ? "ok" : "short"], title: t("Free now: {f} · Forecast: {c}", { f: l.free, c: l.forecast }) }, ok ? "● " + t("In stock") : "● " + t("{f} free", { f: Math.max(0, l.free) }));
  };
  const addRow = () => {
    const prod = h("select", { data: { tour: "line-product" }, "aria-label": t("Product") }, h("option", { value: "" }, t("Add a product…")), productOptions(S).map(([v, l]) => h("option", { value: v }, l)));
    const qty = h("input", { type: "number", min: "0", step: "any", value: "1", class: "in num", data: { tour: "line-qty" }, "aria-label": t("Quantity") });
    const add = () => {
      if (!prod.value) { notify(t("Choose a product"), "error"); return; }
      act(() => D.addSaleLine(S, o.id, { product_id: Number(prod.value), qty: Number(qty.value) }));
    };
    qty.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    return h("tr", { class: "add-row" }, h("td", { class: "text", colspan: 2 }, prod), h("td", null, qty), h("td", { colspan: 6, class: "text" }, btn(t("Add line"), add, { small: true, tour: "btn-add-line" })));
  };
  const showDelivered = o.state === "sale";
  return h("div", null,
    h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "so-lines" } },
      h("thead", null, h("tr", null,
        h("th", { class: "text" }, t("Product")), h("th", { class: "text" }, ""), h("th", null, t("Quantity")),
        showDelivered ? [h("th", null, t("Delivered")), h("th", null, t("Invoiced"))] : h("th", null, t("Availability")),
        h("th", null, t("Unit price")), h("th", null, t("Disc. %")), h("th", null, t("Subtotal")), h("th", null, t("Margin")), editable ? h("th", null, "") : null)),
      h("tbody", null, o.lines.map((l) => h("tr", { data: { tour: `line-${l.code}` } },
        h("td", { class: "text" }, h("b", null, `[${l.code}] `), l.name), h("td", { class: "text muted small" }, l.uom),
        h("td", null, editable ? numIn(l.qty, (v) => D.updateSaleLine(S, l.id, { qty: v }), { min: 0, label: t("Quantity") }) : fmtNum(l.qty, 2)),
        showDelivered ? [h("td", null, fmtNum(l.delivered_qty, 2)), h("td", null, fmtNum(l.invoiced_qty, 2))] : h("td", null, avail(l)),
        h("td", null, editable ? moneyIn(l.unit_price, (v) => D.updateSaleLine(S, l.id, { unit_price: v }), { label: t("Unit price") }) : fmtMoney(l.unit_price)),
        h("td", null, editable ? numIn(l.discount_pct, (v) => D.updateSaleLine(S, l.id, { discount_pct: v ?? 0 }), { min: 0, max: 100, label: t("Discount") }) : fmtNum(l.discount_pct, 1)),
        h("td", null, fmtMoney(l.subtotal)), h("td", { class: l.margin < 0 ? "neg" : null }, fmtMoney(l.margin)),
        editable ? h("td", null, h("button", { class: "icon-btn", title: t("Remove line"), "aria-label": t("Remove line"), on: { click: () => act(() => D.deleteSaleLine(S, l.id)) } }, "🗑")) : null)),
        editable ? addRow() : null))),
    h("div", { class: "totals" },
      h("div", null, h("span", null, t("Untaxed amount")), h("b", null, fmtMoney(o.amount_untaxed))),
      h("div", null, h("span", null, t("IVA (16 %)")), h("b", null, fmtMoney(o.amount_tax))),
      h("div", { class: "grand" }, h("span", null, t("Total")), h("b", { data: { tour: "so-total" } }, fmtMoney(o.amount_total))),
      h("div", { class: "muted small" }, h("span", null, t("Margin")), h("span", null, `${fmtMoney(o.margin)} (${fmtPct(o.margin_pct)})`))),
    editable && o.lines.some((l) => l.track_inventory && l.qty > l.free) ? h("div", { class: "alert warn" }, t("Some lines are not in stock. You can still confirm: the delivery will wait until a receipt arrives (see Inventory → Replenishment).")) : null);
}

export function salesDashboard(ctx) {
  const S = ctx.S;
  const kp = S.get(`SELECT COUNT(*) AS n, COALESCE(SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)), 0) AS rev,
      COALESCE(SUM(l.qty * (l.unit_price * (1 - l.discount_pct / 100.0) - p.cost)), 0) AS margin
    FROM sale_line l JOIN sale_order o ON o.id = l.order_id JOIN product p ON p.id = l.product_id WHERE o.state = 'sale'`);
  const orders = S.val("SELECT COUNT(*) FROM sale_order WHERE state = 'sale'") || 0;
  const quotes = S.val("SELECT COUNT(*) FROM sale_order WHERE state IN ('quotation','sent')") || 0;
  const conv = S.get("SELECT SUM(state = 'sale') AS won, SUM(state IN ('sale','cancel','quotation','sent')) AS all_ FROM sale_order");
  const weekly = S.all(`SELECT strftime('%Y-W%W', o.confirmed_at) AS wk, SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)) / 100.0 AS rev
    FROM sale_line l JOIN sale_order o ON o.id = l.order_id WHERE o.state = 'sale' GROUP BY wk ORDER BY wk`);
  const byProduct = S.all(`SELECT p.code, SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)) / 100.0 AS rev
    FROM sale_line l JOIN sale_order o ON o.id = l.order_id JOIN product p ON p.id = l.product_id WHERE o.state = 'sale' GROUP BY p.id ORDER BY rev DESC LIMIT 10`);
  const byCustomer = S.all(`SELECT c.name, SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)) / 100.0 AS rev
    FROM sale_line l JOIN sale_order o ON o.id = l.order_id JOIN partner c ON c.id = o.partner_id WHERE o.state = 'sale' GROUP BY c.id ORDER BY rev DESC LIMIT 10`);
  const o = D.otif(S).list;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Sales dashboard") }] }),
    h("div", { class: "tiles" },
      kpiTile(t("Revenue (confirmed, untaxed)"), fmtMoney(kp.rev, { decimals: 0 }), { sub: t("{n} orders", { n: orders }) }),
      kpiTile(t("Gross margin"), fmtMoney(kp.margin, { decimals: 0 }), { sub: fmtPct(kp.rev ? kp.margin / kp.rev : null) }),
      kpiTile(t("Average order"), fmtMoney(orders ? kp.rev / orders : 0, { decimals: 0 })),
      kpiTile(t("Open quotations"), quotes, { sub: t("conversion {p}", { p: fmtPct(conv.all_ ? conv.won / conv.all_ : null) }) }),
      ...o.map((k) => kpiTile(t(k.label), D.fmtKpi(k)))),
    h("div", { class: "charts2" },
      section(t("Revenue per week (MXN, untaxed)"), weekly.length ? chart([{ type: "bar", x: weekly.map((r) => r.wk), y: weekly.map((r) => r.rev), marker: { color: PALETTE[0] } }]) : h("p", { class: "muted" }, t("No confirmed order yet."))),
      section(t("Top products"), byProduct.length ? chart([{ type: "bar", orientation: "h", y: byProduct.map((r) => r.code).reverse(), x: byProduct.map((r) => r.rev).reverse(), marker: { color: PALETTE[1] } }], { margin: { l: 80, r: 16, t: 20, b: 30 } }) : h("p", { class: "muted" }, "—")),
      section(t("Top customers"), byCustomer.length ? chart([{ type: "bar", orientation: "h", y: byCustomer.map((r) => r.name).reverse(), x: byCustomer.map((r) => r.rev).reverse(), marker: { color: PALETTE[2] } }], { margin: { l: 200, r: 16, t: 20, b: 30 } }) : h("p", { class: "muted" }, "—"))));
}
