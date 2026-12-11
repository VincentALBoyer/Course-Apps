/* Inventory: stock overview, transfers (deliveries / receipts) with
 * validation, backorders and quality rejection, replenishment (min/max),
 * physical inventory, reorder rules, dashboard. */
import { h, act, notify, modal, formDialog, confirmBox } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtNum, fmtPct, diffDays } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, importButton, listView, badge, statusBar, smartButtons, fieldGrid, notebook, glossaryTip, chart, kpiTile, PALETTE, section } from "../components.js?v=dev";
import { numIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

export function overview(ctx) {
  const S = ctx.S;
  const search = vs("inv.search", "");
  const onlyIssues = vs("inv.issues", false);
  const rows = D.stockOverview(S).filter((r) => r.track_inventory && r.active)
    .filter((r) => !search || `${r.code} ${r.name} ${r.category || ""}`.toLowerCase().includes(search.toLowerCase()))
    .filter((r) => !onlyIssues || r.on_hand <= 0 || (r.min_qty !== null && r.forecast < r.min_qty));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Stock") }], buttons: [btn(t("Replenishment"), () => (location.hash = "#/inventory/replenishment"), { tour: "btn-goto-replenishment" })],
      search: { value: search, onInput: (v) => { ctx.view["inv.search"] = v; ctx.refresh(); } },
      extra: h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: onlyIssues, on: { change: (e) => { ctx.view["inv.issues"] = e.target.checked; ctx.refresh(); } } }), t("Only problems")) }),
    h("p", { class: "muted small" }, t("Forecast = on hand + incoming (confirmed purchases) − outgoing (confirmed sales). Free = on hand − reserved for deliveries.")),
    listView({
      tour: "stock-list", rowTour: (r) => `stock-${r.code}`,
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Product"), text: true }, { key: "category", label: t("Category"), text: true },
        { key: "on_hand", label: t("On hand"), fmt: (v) => fmtNum(v, 0), cls: (r) => (r.on_hand <= 0 ? "neg" : null) },
        { key: "reserved", label: t("Reserved"), fmt: (v) => fmtNum(v, 0) }, { key: "free", label: t("Free"), fmt: (v) => fmtNum(v, 0) },
        { key: "incoming", label: t("Incoming"), fmt: (v) => (v ? `+${fmtNum(v, 0)}` : "0") }, { key: "outgoing", label: t("Outgoing"), fmt: (v) => (v ? `−${fmtNum(v, 0)}` : "0") },
        { key: "forecast", label: t("Forecast"), fmt: (v) => h("b", null, fmtNum(v, 0)), cls: (r) => (r.min_qty !== null && r.forecast < r.min_qty ? "warn-cell" : null) },
        { key: "min_qty", label: t("Min / Max"), fmt: (v, r) => (v === null ? h("span", { class: "muted" }, "—") : `${fmtNum(r.min_qty)} / ${fmtNum(r.max_qty)}${r.auto ? " ⚙" : ""}`) },
        { key: "value", label: t("Value (cost)"), fmt: (v) => fmtMoney(v, { decimals: 0 }), sum: (rs) => fmtMoney(rs.reduce((s, r) => s + r.value, 0), { decimals: 0 }) },
      ],
      rows, onOpen: (r) => (location.hash = `#/products/${r.id}?tab=inventory`),
      empty: t("No stockable product yet. Import the inventory view of your products (Products → ⬆ Import) and the physical count."),
    }));
}

export function transfers(ctx, m, q) {
  const S = ctx.S;
  const type = q.type || "";
  const show = vs(`tr.show.${type}`, "open");
  const where = [], args = [];
  if (type) { where.push("k.type = ?"); args.push(type); }
  if (show === "open") where.push("k.state NOT IN ('done','cancel')");
  if (q.origin) { const [ot, oid] = q.origin.split(":"); where.push("k.origin_type = ? AND k.origin_id = ?"); args.push(ot, Number(oid)); }
  const today = S.today();
  const rows = S.all(`SELECT k.*, p.name AS partner_name,
      CASE k.origin_type WHEN 'sale_order' THEN (SELECT number FROM sale_order WHERE id = k.origin_id) WHEN 'purchase_order' THEN (SELECT number FROM purchase_order WHERE id = k.origin_id) END AS origin_number,
      (SELECT SUM(demand_qty) FROM move WHERE picking_id = k.id) AS qty
    FROM picking k LEFT JOIN partner p ON p.id = k.partner_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY k.state IN ('done','cancel'), k.scheduled_date, k.id`, args);
  const title = type === "out" ? t("Deliveries") : type === "in" ? t("Receipts") : t("Transfers");
  return h("div", null,
    controlPanel({ crumbs: [{ label: title }], buttons: [glossaryTip(type === "in" ? "picking_in" : "picking_out")],
      extra: h("div", { class: "chips" }, [["open", t("To do")], ["all", t("All")]].map(([k, l]) => h("button", { class: ["chip", show === k && "active"], on: { click: () => { ctx.view[`tr.show.${type}`] = k; ctx.refresh(); } } }, l))) }),
    listView({
      tour: "transfers-list", rowTour: (r) => `pick-${r.number}`,
      columns: [
        { key: "number", label: t("Reference"), text: true }, { key: "partner_name", label: t("Contact"), text: true }, { key: "origin_number", label: t("Source document"), text: true },
        { key: "scheduled_date", label: type === "in" ? t("Expected (promised)") : t("Scheduled"), fmt: (v, r) => h("span", { class: r.state !== "done" && r.state !== "cancel" && v < today && r.type === "out" ? "neg" : null }, fmtDate(v)) },
        type !== "out" ? { key: "arrival_date", label: t("Truck arrives"), fmt: (v, r) => (r.type === "in" && r.state === "ready" ? (v && v > today ? fmtDate(v) : h("b", { class: "ok" }, t("arrived"))) : "") } : null,
        { key: "done_date", label: t("Done"), fmt: fmtDate }, { key: "qty", label: t("Quantity"), fmt: (v) => fmtNum(v, 0) },
        { key: "state", label: t("Status"), fmt: (v) => badge(v) },
      ].filter(Boolean),
      rows, onOpen: (r) => (location.hash = `#/inventory/picking/${r.id}`), empty: type === "out" ? t("No delivery to process. Confirm a sales order to create one.") : t("Nothing to receive. Confirm a purchase order to create a receipt."),
    }));
}

export function pickingForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const k = D.pickingDetail(S, id);
  ctx.doc = { type: "picking", id };
  const key = `pk.${id}`;
  const st = vs(key, () => ({ done: {}, rejected: {} }));
  const open = k.state !== "done" && k.state !== "cancel";
  const isIn = k.type === "in";
  const defDone = (mv) => (st.done[mv.id] !== undefined ? st.done[mv.id] : isIn ? mv.demand_qty : mv.reserved_qty);
  const validate = async () => {
    const done = {}, rejected = {};
    for (const mv of k.moves.filter((x) => x.state === "open")) { done[mv.id] = Number(defDone(mv)); if (isIn) rejected[mv.id] = Number(st.rejected[mv.id] || 0); }
    let backorder = true;
    let needBo = false;
    try { needBo = D.needsBackorder(S, id, { done, rejected }); } catch (e) { needBo = false; }
    if (needBo && !k.moves.every((mv) => mv.state !== "open" || done[mv.id] === 0)) {
      backorder = await new Promise((resolve) => {
        let answered = false;
        modal({
          title: t("Create a backorder?"), tour: "backorder-dialog",
          body: h("div", null, h("p", null, t("You processed less than the initial demand.")),
            h("p", { class: "muted" }, isIn ? t("Create a backorder if you expect the vendor to send the remaining products later. No backorder = the rest is cancelled.") : t("Create a backorder if you will ship the remaining products later (the customer waits). No backorder = the rest is cancelled."))),
          actions: [
            { label: t("No backorder"), tour: "btn-no-backorder", onClick: () => { answered = true; resolve(false); } },
            { label: t("Create backorder"), primary: true, tour: "btn-create-backorder", onClick: () => { answered = true; resolve(true); } },
          ],
          onClose: () => { if (!answered) resolve(null); },
        });
      });
      if (backorder === null) return;
    }
    act(() => {
      const r = D.validatePicking(S, id, { done, rejected, backorder });
      delete ctx.view[key];
      notify(r.backorder ? t("Validated. Backorder {n} created for the rest.", { n: r.backorder.number }) : t("{n} validated.", { n: k.number }), "success");
    });
  };
  const states = isIn ? [{ key: "ready", label: "Ready" }, { key: "done", label: "Done" }] : [{ key: "waiting", label: "Waiting" }, { key: "ready", label: "Ready" }, { key: "done", label: "Done" }];
  if (k.state === "cancel") states.push({ key: "cancel", label: "Cancelled" });
  const notArrived = isIn && open && !k.arrived;
  const originHref = k.origin_type === "sale_order" ? `#/sales/order/${k.origin_id}` : k.origin_type === "purchase_order" ? `#/purchase/order/${k.origin_id}` : null;
  const bo = S.all("SELECT id, number FROM picking WHERE backorder_of = ?", [id]);
  return h("div", null,
    controlPanel({ crumbs: [{ label: isIn ? t("Receipts") : t("Deliveries"), href: `#/inventory/transfers?type=${k.type}` }, { label: k.number }], buttons: [glossaryTip(isIn ? "picking_in" : "picking_out")] }),
    h("div", { class: "sheet" },
      statusBar({
        actions: [
          open ? btn(t("Validate"), validate, { primary: !notArrived && (isIn || k.state === "ready"), tour: "btn-validate", disabled: notArrived, title: notArrived ? t("The truck has not arrived yet") : null }) : null,
          open && !isIn ? btn(t("Check availability"), () => act(() => S.tx(() => { for (const mv of k.moves) D.reserveProduct(S, mv.product_id); }))) : null,
          open ? btn(t("Cancel"), async () => { if (await confirmBox(t("Cancel {n}?", { n: k.number }), { danger: true, ok: t("Cancel transfer") })) act(() => D.cancelPicking(S, id)); }) : null,
        ],
        states, current: k.state,
      }),
      h("div", { class: "sheet-body" },
        smartButtons([
          originHref ? { icon: isIn ? "🛒" : "🧾", label: t("Source document"), value: k.origin_number, onClick: () => (location.hash = originHref) } : null,
          k.backorder_of ? { icon: "↩", label: t("Backorder of"), value: S.val("SELECT number FROM picking WHERE id = ?", [k.backorder_of]), onClick: () => (location.hash = `#/inventory/picking/${k.backorder_of}`) } : null,
          bo.length ? { icon: "⤵", label: t("Backorder"), value: bo[0].number, onClick: () => (location.hash = `#/inventory/picking/${bo[0].id}`) } : null,
        ]),
        h("h1", { class: "doc-title" }, k.number),
        notArrived ? h("div", { class: "alert info", data: { tour: "not-arrived" } }, t("The truck from {v} arrives on {d}. Advance the clock (+1 day / +1 week) to receive it.", { v: k.partner_name, d: fmtDate(k.arrival_date) })) : null,
        !isIn && k.state === "waiting" ? h("div", { class: "alert warn" }, t("Waiting: not enough free stock to reserve. Receive goods first (Inventory → Replenishment / Purchase).")) : null,
        k.late ? h("div", { class: "alert error" }, t("Late: the delivery was promised for {d}.", { d: fmtDate(k.scheduled_date) })) : null,
        fieldGrid([
          [isIn ? t("Receive from") : t("Delivery address"), k.partner_name],
          [isIn ? t("Expected (vendor promise)") : t("Scheduled (promised to customer)"), fmtDate(k.scheduled_date)],
          isIn && k.arrival_date ? [t("Truck arrival"), fmtDate(k.arrival_date)] : null,
          k.done_date ? [t("Effective date"), fmtDate(k.done_date)] : null,
          isIn && k.state === "done" ? [t("On time?"), badge(k.on_time ? "on_time" : "late", k.on_time ? t("On time") : t("{n} day(s) late", { n: diffDays(k.scheduled_date, k.done_date) }))] : null,
          [t("Source document"), k.origin_number || "—"],
        ]),
        notebook([
          { id: "ops", label: t("Operations"), render: () => h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "pick-lines" } },
            h("thead", null, h("tr", null, h("th", { class: "text" }, t("Product")), h("th", null, t("Demand")), !isIn ? h("th", null, t("Reserved")) : null, h("th", null, isIn ? t("Received") : t("Quantity done")), isIn ? h("th", null, t("Rejected (quality)")) : null, h("th", null, t("On hand now")))),
            h("tbody", null, k.moves.map((mv) => h("tr", { class: mv.state === "cancel" ? "muted" : null },
              h("td", { class: "text" }, h("b", null, `[${mv.code}] `), mv.name),
              h("td", null, fmtNum(mv.demand_qty, 2)),
              !isIn ? h("td", null, fmtNum(mv.reserved_qty, 2)) : null,
              h("td", null, open && mv.state === "open" ? h("input", { type: "number", class: "in num", min: 0, step: "any", value: defDone(mv), "aria-label": t("Quantity done"), data: { tour: `done-${mv.code}` }, on: { change: (e) => { st.done[mv.id] = e.target.value; } } }) : fmtNum(mv.done_qty, 2)),
              isIn ? h("td", null, open && mv.state === "open" ? h("input", { type: "number", class: "in num", min: 0, step: "any", value: st.rejected[mv.id] ?? 0, "aria-label": t("Rejected"), data: { tour: `rejected-${mv.code}` }, on: { change: (e) => { st.rejected[mv.id] = e.target.value; } } }) : fmtNum(mv.rejected_qty, 2)) : null,
              h("td", null, fmtNum(mv.on_hand, 2))))))) },
          { id: "data", label: t("Data"), render: () => dataTab(S, "picking", id) },
        ], vs(`pk.tab.${id}`, "ops"), (x) => { ctx.view[`pk.tab.${id}`] = x; ctx.refresh(); }),
        isIn && open ? h("p", { class: "muted small" }, t("Quality check: units you reject do not enter stock and count in the supplier's defect rate.")) : null),
      chatter(S, "picking", id)));
}

export function replenishment(ctx) {
  const S = ctx.S;
  const showAll = vs("repl.all", false);
  const rows = D.replenishmentList(S, { showAll });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Replenishment") }], buttons: [glossaryTip("reorder_rule"),
      rows.some((r) => r.to_order > 0 && !r.snoozed) ? btn(t("Order all"), () => act(() => { let n = 0; for (const r of rows.filter((x) => x.to_order > 0 && !x.snoozed)) { D.orderReplenishment(S, r.id); n++; } notify(t("{n} line(s) ordered: see Purchase → RFQs.", { n }), "success"); }), { tour: "btn-order-all" }) : null],
      extra: h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: showAll, on: { change: (e) => { ctx.view["repl.all"] = e.target.checked; ctx.refresh(); } } }), t("Show all rules")) }),
    h("div", { class: "teach" }, "💡 ", t("(s, S) policy: when forecast + quantity already on RFQs < min (s), To order = max (S) − (forecast + on RFQs). Order once = put it on the cheapest valid vendor's RFQ. Automate = do it automatically whenever the forecast changes. Snooze = hide it for a week.")),
    listView({
      tour: "repl-list", rowTour: (r) => `repl-${r.code}`,
      columns: [
        { key: "code", label: t("Product"), text: true, fmt: (v, r) => [h("b", null, v), " ", r.name] },
        { key: "on_hand", label: t("On hand"), fmt: (v) => fmtNum(v) }, { key: "forecast", label: t("Forecast"), fmt: (v) => h("b", null, fmtNum(v)) },
        { key: "in_rfq", label: t("On RFQs"), fmt: (v) => fmtNum(v) }, { key: "min_qty", label: t("Min"), fmt: (v) => fmtNum(v) }, { key: "max_qty", label: t("Max"), fmt: (v) => fmtNum(v) },
        { key: "to_order", label: t("To order"), fmt: (v, r) => h("b", { class: v > 0 ? "accent" : "muted", data: { tour: `to-order-${r.code}` } }, fmtNum(v)) },
        { key: "vendor", label: t("Vendor"), text: true, fmt: (v, r) => (r.to_order > 0 ? v || h("span", { class: "neg" }, t("no vendor price!")) : "") },
        { key: "id", label: "", text: true, fmt: (v, r) => h("div", { class: "row-actions" },
          r.to_order > 0 && !r.snoozed ? btn(t("Order once"), (e) => { e.stopPropagation(); act(() => { D.orderReplenishment(S, r.id); notify(t("{q} × {c} added to an RFQ.", { q: r.order_qty, c: r.code }), "success"); }); }, { small: true, primary: true, tour: `btn-order-once-${r.code}` }) : null,
          btn(r.auto ? t("Manual") : t("Automate"), (e) => { e.stopPropagation(); act(() => D.setRuleAuto(S, r.id, !r.auto)); }, { small: true, tour: `btn-automate-${r.code}`, title: r.auto ? t("Back to manual ordering") : t("Order automatically when forecast < min") }),
          r.to_order > 0 && !r.snoozed ? btn(t("Snooze"), (e) => { e.stopPropagation(); act(() => D.snoozeRule(S, r.id, 7)); }, { small: true }) : r.snoozed ? h("span", { class: "muted small" }, t("snoozed")) : null) },
      ],
      rows, empty: showAll ? t("No reorder rule yet. Create them in Inventory → Reorder rules (New or ⬆ Import).") : t("Nothing to replenish: every forecast is above its minimum. ✓"),
    }));
}

export function count(ctx) {
  const S = ctx.S;
  const rows = D.stockOverview(S).filter((r) => r.track_inventory && r.active);
  const pending = rows.filter((r) => r.counted !== null && r.counted !== undefined).length;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Physical inventory") }], buttons: [glossaryTip("count"), importButton(["stock"]),
      btn(t("Apply all"), async () => {
        if (!pending) { notify(t("Enter at least one counted quantity first."), "error"); return; }
        if (await confirmBox(t("Replace the on-hand quantity of {n} product(s) by the counted quantity?", { n: pending }), { ok: t("Apply") })) act(() => { const n = D.applyInventory(S); notify(t("{n} adjustment(s) posted.", { n }), "success"); });
      }, { primary: pending > 0, tour: "btn-apply-inventory" }),
      pending ? btn(t("Clear counts"), () => act(() => S.tx(() => S.run("UPDATE stock_quant SET counted = NULL"))), { small: true }) : null] }),
    h("p", { class: "muted small" }, t("Type what you really counted on the shelf, then Apply all. The difference is posted as an inventory adjustment (see Behind the scenes).")),
    listView({
      tour: "count-list",
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Product"), text: true },
        { key: "on_hand", label: t("System quantity"), fmt: (v) => fmtNum(v, 2) },
        { key: "counted", label: t("Counted quantity"), fmt: (v, r) => numIn(v, (x) => D.setCounted(S, r.id, x), { min: 0, tour: `count-${r.code}`, label: t("Counted quantity") }) },
        { key: "diff", label: t("Difference"), fmt: (v, r) => (r.counted === null || r.counted === undefined ? "" : h("b", { class: r.counted - r.on_hand < 0 ? "neg" : r.counted - r.on_hand > 0 ? "ok" : null }, `${r.counted - r.on_hand >= 0 ? "+" : ""}${fmtNum(r.counted - r.on_hand, 2)}`)) },
        { key: "cost", label: t("Value of difference"), fmt: (v, r) => (r.counted === null || r.counted === undefined ? "" : fmtMoney(Math.round((r.counted - r.on_hand) * r.cost), { sign: true })) },
      ],
      rows, empty: t("No stockable product yet."),
    }));
}

export function rules(ctx) {
  const S = ctx.S;
  const rows = S.all("SELECT r.*, p.code, p.name, p.uom FROM reorder_rule r JOIN product p ON p.id = r.product_id ORDER BY p.code");
  const add = () => formDialog(t("New reorder rule"), [
    { key: "product_id", label: t("Product"), type: "select", options: S.all("SELECT id, code, name FROM product WHERE track_inventory = 1 AND active = 1 AND id NOT IN (SELECT product_id FROM reorder_rule) ORDER BY code").map((p) => [p.id, `[${p.code}] ${p.name}`]) },
    { key: "min_qty", label: t("Min (reorder point, s)"), type: "number", value: 0, min: 0, required: true },
    { key: "max_qty", label: t("Max (order up to, S)"), type: "number", value: 0, min: 0, required: true },
    { key: "auto", label: t("Order automatically"), type: "checkbox", value: false },
  ], { tour: "rule-dialog", onSubmit: (v) => D.saveReorderRule(S, v) });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Reorder rules") }], buttons: [btn(t("New"), add, { primary: true, tour: "btn-new-rule" }), importButton(["reorder_rules"]), glossaryTip("reorder_rule")] }),
    listView({
      tour: "rules-list",
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Product"), text: true },
        { key: "min_qty", label: t("Min"), fmt: (v, r) => numIn(v, (x) => D.saveReorderRule(S, { product_id: r.product_id, min_qty: x, max_qty: r.max_qty, auto: r.auto }), { min: 0, label: t("Min"), tour: `rule-min-${r.code}` }) },
        { key: "max_qty", label: t("Max"), fmt: (v, r) => numIn(v, (x) => D.saveReorderRule(S, { product_id: r.product_id, min_qty: r.min_qty, max_qty: x, auto: r.auto }), { min: 0, label: t("Max"), tour: `rule-max-${r.code}` }) },
        { key: "auto", label: t("Trigger"), fmt: (v, r) => btn(v ? "⚙ " + t("Auto") : t("Manual"), () => act(() => D.setRuleAuto(S, r.id, !v)), { small: true }) },
        { key: "snoozed_until", label: t("Snoozed until"), fmt: fmtDate },
        { key: "id", label: "", fmt: (v) => h("button", { class: "icon-btn", title: t("Delete"), "aria-label": t("Delete"), on: { click: async () => { if (await confirmBox(t("Delete this reorder rule?"), { danger: true, ok: t("Delete") })) act(() => D.deleteReorderRule(S, v)); } } }, "🗑") },
      ],
      rows, empty: t("No reorder rule yet."),
    }));
}

export function invDashboard(ctx) {
  const S = ctx.S;
  const wc = D.workingCapital(S);
  const get = (k) => wc.list.find((x) => x.key === k);
  const val = S.all(`SELECT date, SUM(value) / 100.0 AS v FROM stock_snapshot GROUP BY date ORDER BY date`);
  const stockouts = S.all(`SELECT date, SUM(on_hand <= 0) AS n FROM stock_snapshot GROUP BY date ORDER BY date`);
  const ov = D.stockOverview(S).filter((r) => r.track_inventory && r.active);
  const top = [...ov].sort((a, b) => b.value - a.value).slice(0, 10);
  const lateOut = S.val("SELECT COUNT(*) FROM picking WHERE type = 'out' AND state IN ('waiting','ready') AND scheduled_date < ?", [S.today()]) || 0;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Inventory dashboard") }] }),
    h("div", { class: "tiles" },
      kpiTile(t("Inventory value"), fmtMoney(ov.reduce((s, r) => s + r.value, 0), { decimals: 0 })),
      kpiTile(t("Products out of stock"), ov.filter((r) => r.on_hand <= 0).length, { tone: ov.some((r) => r.on_hand <= 0) ? "warn" : null }),
      kpiTile(t("Late deliveries"), lateOut, { tone: lateOut ? "bad" : null }),
      kpiTile("DIO", D.fmtKpi(get("dio"))), kpiTile(t("Inventory turnover"), D.fmtKpi(get("turnover")))),
    h("div", { class: "charts2" },
      section(t("Inventory value over time (MXN, at cost)"), val.length ? chart([{ type: "scatter", mode: "lines", x: val.map((r) => r.date), y: val.map((r) => r.v), line: { color: PALETTE[0] } }]) : h("p", { class: "muted" }, t("The daily snapshot starts when you advance the clock."))),
      section(t("Products at zero stock per day"), stockouts.length ? chart([{ type: "bar", x: stockouts.map((r) => r.date), y: stockouts.map((r) => r.n), marker: { color: PALETTE[4] } }]) : h("p", { class: "muted" }, "—")),
      section(t("Stock value by product (top 10)"), top.length ? chart([{ type: "bar", x: top.map((r) => r.code), y: top.map((r) => r.value / 100), marker: { color: PALETTE[1] } }]) : h("p", { class: "muted" }, "—")),
      section(t("On hand vs min / max"), ov.some((r) => r.min_qty !== null) ? chart([
        { type: "bar", name: t("On hand"), x: ov.filter((r) => r.min_qty !== null).map((r) => r.code), y: ov.filter((r) => r.min_qty !== null).map((r) => r.on_hand), marker: { color: PALETTE[0] } },
        { type: "scatter", mode: "markers", name: t("Min"), x: ov.filter((r) => r.min_qty !== null).map((r) => r.code), y: ov.filter((r) => r.min_qty !== null).map((r) => r.min_qty), marker: { color: PALETTE[4], symbol: "line-ew-open", size: 18 } },
        { type: "scatter", mode: "markers", name: t("Max"), x: ov.filter((r) => r.min_qty !== null).map((r) => r.code), y: ov.filter((r) => r.min_qty !== null).map((r) => r.max_qty), marker: { color: PALETTE[2], symbol: "line-ew-open", size: 18 } },
      ]) : h("p", { class: "muted" }, t("No reorder rule yet.")))));
}
