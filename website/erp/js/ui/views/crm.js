/* CRM: pipeline (kanban), opportunity list and form, customers, dashboard. */
import { h, act, notify, formDialog, confirmBox } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtPct, toCents, addDays } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, importButton, listView, badge, statusBar, smartButtons, fieldGrid, notebook, glossaryTip, chart, kpiTile, PALETTE, section } from "../components.js?v=dev";
import { textIn, moneyIn, numIn, dateIn, selectIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

const customerOptions = (S) => S.all("SELECT id, code, name FROM partner WHERE is_customer = 1 AND active = 1 ORDER BY name").map((p) => [p.id, `${p.name} (${p.code})`]);

export async function newOpportunity(ctx, preset = {}) {
  const S = ctx.S;
  const custs = customerOptions(S);
  if (!custs.length) { notify(t("Create or import customers first."), "error"); return; }
  const id = await formDialog(t("New opportunity"), [
    { key: "name", label: t("Opportunity"), required: true, tour: "opp-name", placeholder: t("e.g. 10 chairs for the new office") },
    { key: "partner_id", label: t("Customer"), type: "select", options: custs, value: preset.partner_id, tour: "opp-customer" },
    { key: "expected_revenue", label: t("Expected revenue (MXN)"), type: "number", value: 0, min: 0, step: "0.01", tour: "opp-revenue" },
    { key: "stage_id", label: t("Stage"), type: "select", options: D.stages(S).filter((s) => !s.is_won).map((s) => [s.id, t(s.name)]) },
    { key: "expected_close", label: t("Expected closing"), type: "date", value: addDays(S.today(), 30) },
  ], { tour: "opp-dialog", onSubmit: (v) => D.createOpportunity(S, { ...v, partner_id: Number(v.partner_id), stage_id: Number(v.stage_id), expected_revenue: toCents(v.expected_revenue) }) });
  if (id) location.hash = `#/crm/opportunity/${id}`;
}

export function pipeline(ctx) {
  const S = ctx.S;
  const showClosed = vs("crm.closed", false);
  const stages = D.stages(S);
  const opps = S.all(`SELECT o.*, p.name AS partner_name, (SELECT COUNT(*) FROM sale_order s WHERE s.opportunity_id = o.id AND s.state <> 'cancel') AS n_quotes,
    (SELECT COUNT(*) FROM activity a WHERE a.opportunity_id = o.id AND a.done = 0) AS n_act, (SELECT MIN(due_date) FROM activity a WHERE a.opportunity_id = o.id AND a.done = 0) AS next_act
    FROM opportunity o JOIN partner p ON p.id = o.partner_id WHERE ${showClosed ? "1" : "o.status <> 'lost'"} ORDER BY o.priority DESC, o.id`);
  const card = (o) => h("article", {
    class: ["kcard", o.status === "lost" && "lost", o.status === "won" && "won"], draggable: "true", tabindex: 0, data: { tour: `kcard-${o.id}`, id: o.id },
    on: {
      dragstart: (e) => { e.dataTransfer.setData("text/plain", String(o.id)); e.dataTransfer.effectAllowed = "move"; },
      click: () => (location.hash = `#/crm/opportunity/${o.id}`),
      keydown: (e) => { if (e.key === "Enter") location.hash = `#/crm/opportunity/${o.id}`; },
    },
  },
    h("b", null, o.name), h("div", { class: "muted small" }, o.partner_name),
    h("div", { class: "kmeta" }, h("span", null, fmtMoney(o.expected_revenue, { decimals: 0 })), h("span", { title: t("Priority") }, "★".repeat(o.priority || 0)),
      o.n_act ? h("span", { class: ["act-dot", o.next_act < S.today() && "late"], title: t("Next activity {d}", { d: fmtDate(o.next_act) }) }, "🕑") : null,
      o.n_quotes ? h("span", { title: t("Quotations") }, `🧾${o.n_quotes}`) : null,
      o.status !== "open" ? badge(o.status) : null));
  const cols = stages.map((st) => {
    const items = opps.filter((o) => o.stage_id === st.id);
    const total = items.reduce((s, o) => s + (o.status === "lost" ? 0 : o.expected_revenue), 0);
    const col = h("section", { class: "kcol", data: { tour: `kcol-${st.name.toLowerCase()}`, stage: st.id }, "aria-label": t(st.name),
      on: {
        dragover: (e) => { e.preventDefault(); col.classList.add("over"); },
        dragleave: () => col.classList.remove("over"),
        drop: (e) => { e.preventDefault(); col.classList.remove("over"); const id = Number(e.dataTransfer.getData("text/plain")); if (id) act(() => D.moveStage(S, id, st.id)); },
      } },
      h("header", null, h("b", null, t(st.name)), h("span", { class: "muted small" }, ` ${st.probability}% · ${items.length}`), h("div", { class: "kbar" }, fmtMoney(total, { decimals: 0 }))),
      items.map(card));
    return col;
  });
  return h("div", null,
    controlPanel({
      crumbs: [{ label: t("Pipeline") }],
      buttons: [btn(t("New"), () => newOpportunity(ctx), { primary: true, tour: "btn-new-opportunity" }), importButton(["opportunities"]), glossaryTip("opportunity")],
      extra: h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: showClosed, on: { change: (e) => { ctx.view["crm.closed"] = e.target.checked; ctx.refresh(); } } }), t("Show lost")),
      switcher: [{ icon: "▦", label: t("Kanban"), active: true, onClick: () => {} }, { icon: "☰", label: t("List"), onClick: () => (location.hash = "#/crm/list") }],
    }),
    h("p", { class: "muted small" }, t("Drag a card to another stage, or open it. Dropping on Won marks the deal as won.")),
    h("div", { class: "kanban", data: { tour: "kanban" } }, cols));
}

export function oppList(ctx) {
  const S = ctx.S;
  const q = vs("crm.search", "");
  const rows = S.all(`SELECT o.*, p.name AS partner_name, s.name AS stage FROM opportunity o JOIN partner p ON p.id = o.partner_id JOIN crm_stage s ON s.id = o.stage_id ORDER BY o.id DESC`)
    .filter((r) => !q || `${r.name} ${r.partner_name}`.toLowerCase().includes(q.toLowerCase()));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Opportunities") }], buttons: [btn(t("New"), () => newOpportunity(ctx), { primary: true }), importButton(["opportunities"])],
      search: { value: q, onInput: (v) => { ctx.view["crm.search"] = v; ctx.refresh(); } },
      switcher: [{ icon: "▦", label: t("Kanban"), onClick: () => (location.hash = "#/crm") }, { icon: "☰", label: t("List"), active: true, onClick: () => {} }] }),
    listView({
      columns: [
        { key: "name", label: t("Opportunity"), text: true }, { key: "partner_name", label: t("Customer"), text: true }, { key: "stage", label: t("Stage"), text: true, fmt: (v) => t(v) },
        { key: "expected_revenue", label: t("Expected revenue"), fmt: (v) => fmtMoney(v), sum: (rs) => fmtMoney(rs.reduce((s, r) => s + r.expected_revenue, 0)) },
        { key: "probability", label: "%", fmt: (v) => `${v}%` }, { key: "expected_close", label: t("Expected closing"), fmt: fmtDate },
        { key: "status", label: t("Status"), fmt: (v) => badge(v) }, { key: "lost_reason", label: t("Lost reason"), text: true, fmt: (v) => (v ? t(v) : "") },
      ],
      rows, onOpen: (r) => (location.hash = `#/crm/opportunity/${r.id}`),
    }));
}

export function oppForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const op = D.opportunityDetail(S, id);
  ctx.doc = { type: "opportunity", id };
  const stages = D.stages(S);
  const tab = vs(`opp.tab.${id}`, "activities");
  const markLost = async () => {
    const v = await formDialog(t("Mark as lost"), [{ key: "reason", label: t("Lost reason"), type: "select", options: [["Price too high", t("Price too high")], ["Chose a competitor", t("Chose a competitor")], ["Delivery time too long", t("Delivery time too long")], ["Budget postponed", t("Budget postponed")], ["No answer", t("No answer")]], tour: "lost-reason" }, { key: "note", label: t("Note (optional)") }],
      { okLabel: t("Mark as lost"), onSubmit: (v) => { D.markLost(S, id, v.note ? `${v.reason} — ${v.note}` : v.reason); return true; } });
    if (v) notify(t("Opportunity lost"), "info");
  };
  const newQuote = () => act(() => { const so = D.newQuotationFromOpportunity(S, id); location.hash = `#/sales/order/${so}`; });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Pipeline"), href: "#/crm" }, { label: op.name }], buttons: [glossaryTip("opportunity")] }),
    h("div", { class: "sheet" },
      statusBar({
        actions: [
          op.status !== "lost" ? btn(t("New Quotation"), newQuote, { primary: true, tour: "btn-new-quotation" }) : null,
          op.status === "open" ? btn(t("Won"), () => act(() => D.markWon(S, id), { ok: t("🎉 Opportunity won") }), { tour: "btn-mark-won" }) : null,
          op.status === "open" ? btn(t("Lost"), markLost, { tour: "btn-mark-lost" }) : null,
          op.status !== "open" ? btn(t("Restore"), () => act(() => D.restoreOpportunity(S, id))) : null,
        ],
        states: stages.map((s) => ({ key: s.id, label: s.name })), current: op.stage_id,
      }),
      h("div", { class: "sb-click muted small" }, t("Move to stage:"), " ", stages.map((s) => h("button", { class: ["chip", s.id === op.stage_id && "active"], disabled: op.status === "lost", data: { tour: `stage-${s.name.toLowerCase()}` }, on: { click: () => act(() => D.moveStage(S, id, s.id)) } }, t(s.name)))),
      h("div", { class: "sheet-body" },
        smartButtons([{ icon: "🧾", label: t("Quotations"), value: op.quotations.length, tour: "smart-quotations", onClick: op.quotations.length ? () => (location.hash = op.quotations.length === 1 ? `#/sales/order/${op.quotations[0].id}` : `#/sales?opportunity=${id}`) : null }]),
        op.status !== "open" ? h("div", { class: `ribbon ribbon-${op.status}` }, t(op.status === "won" ? "WON" : "LOST")) : null,
        h("h1", { class: "doc-title" }, textIn(op.name, (v) => D.updateOpportunity(S, id, { name: v }), { cls: "in title", label: t("Opportunity") })),
        fieldGrid([
          [t("Customer"), selectIn(customerOptions(S), op.partner_id, (v) => D.updateOpportunity(S, id, { partner_id: Number(v) }))],
          [t("Expected revenue"), moneyIn(op.expected_revenue, (v) => D.updateOpportunity(S, id, { expected_revenue: v }), { tour: "opp-revenue-field" })],
          [t("Probability (%)"), numIn(op.probability, (v) => D.updateOpportunity(S, id, { probability: v }), { min: 0, max: 100 })],
          [t("Expected closing"), dateIn(op.expected_close, (v) => D.updateOpportunity(S, id, { expected_close: v }))],
          [t("Priority"), h("span", { class: "stars" }, [1, 2, 3].map((n) => h("button", { class: ["star", n <= op.priority && "on"], "aria-label": t("Priority {n}", { n }), on: { click: () => act(() => D.updateOpportunity(S, id, { priority: op.priority === n ? n - 1 : n })) } }, "★")))],
          op.lost_reason ? [t("Lost reason"), t(op.lost_reason)] : null,
        ]),
        h("div", { class: "teach" }, "💡 ", t("A deal is not a transaction: the opportunity has an expected revenue and a probability, but no products. The products, quantities and prices live on the quotation (sales module).")),
        notebook([
          { id: "activities", label: t("Activities"), render: () => activities(ctx, op) },
          { id: "data", label: t("Data"), render: () => dataTab(S, "opportunity", id) },
        ], tab, (x) => { ctx.view[`opp.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "opportunity", id)));
}

function activities(ctx, op) {
  const S = ctx.S;
  const add = () => formDialog(t("Schedule an activity"), [
    { key: "type", label: t("Type"), type: "select", options: [["call", t("Call")], ["email", t("Email")], ["meeting", t("Meeting")], ["demo", t("Product demo")]] },
    { key: "due_date", label: t("Due date"), type: "date", value: addDays(S.today(), 2) },
    { key: "summary", label: t("Summary"), required: true, tour: "act-summary" },
  ], { tour: "act-dialog", onSubmit: (v) => D.addActivity(S, op.id, v) });
  return h("div", null,
    btn(t("Schedule activity"), add, { small: true, tour: "btn-schedule-activity" }),
    op.activities.length ? h("ul", { class: "acts" }, op.activities.map((a) => h("li", { class: [a.done && "done", !a.done && a.due_date < S.today() && "late"] },
      h("span", null, { call: "📞", email: "✉️", meeting: "👥", demo: "🖥️" }[a.type] || "•", " "), h("b", null, fmtDate(a.due_date)), " ", a.summary,
      !a.done ? btn(t("Done"), () => act(() => D.completeActivity(S, a.id)), { small: true }) : h("span", { class: "muted" }, " ✓")))) : h("p", { class: "muted" }, t("No activity yet.")));
}

export function customers(ctx) {
  const S = ctx.S;
  const f = vs("crm.lc", "");
  const rows = S.all(`SELECT p.*, (SELECT COUNT(*) FROM sale_order o WHERE o.partner_id = p.id AND o.state = 'sale') AS orders,
      (SELECT COALESCE(SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)), 0) FROM sale_line l JOIN sale_order o ON o.id = l.order_id WHERE o.partner_id = p.id AND o.state = 'sale') AS revenue,
      (SELECT AVG(score) FROM nps_response n WHERE n.partner_id = p.id) AS nps_avg,
      (SELECT COALESCE(SUM(expected_revenue), 0) FROM opportunity WHERE partner_id = p.id AND status = 'open') AS pipeline
    FROM partner p WHERE p.is_customer = 1 ORDER BY revenue DESC, p.name`).filter((r) => !f || r.lifecycle_stage === f);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Customers") }], buttons: [btn(t("New"), () => (location.hash = "#/contacts/new?type=customer"), { primary: true, tour: "btn-new-customer" }), importButton(["customers"])],
      extra: h("div", { class: "chips" }, [["", t("All")], ["prospect", t("Prospect")], ["active", t("Active")], ["at_risk", t("At risk")], ["lost", t("Lost")]].map(([k, l]) => h("button", { class: ["chip", f === k && "active"], on: { click: () => { ctx.view["crm.lc"] = k; ctx.refresh(); } } }, l))) }),
    listView({
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Customer"), text: true }, { key: "segment", label: t("Segment"), text: true },
        { key: "lifecycle_stage", label: t("Lifecycle"), fmt: (v) => badge(v) }, { key: "demand_avg_week", label: t("Avg qty / week") },
        { key: "pipeline", label: t("Open pipeline"), fmt: (v) => fmtMoney(v, { decimals: 0 }) }, { key: "orders", label: t("Orders") },
        { key: "revenue", label: t("Revenue (untaxed)"), fmt: (v) => fmtMoney(v, { decimals: 0 }) }, { key: "nps_avg", label: t("Avg NPS score"), fmt: (v) => (v === null ? "—" : v.toFixed(1)) },
      ],
      rows, onOpen: (r) => (location.hash = `#/contacts/${r.id}`), tour: "customers-list",
    }));
}

export function dashboard(ctx) {
  const S = ctx.S;
  const k = D.crmKpis(S).list;
  const get = (key) => k.find((x) => x.key === key);
  const byStage = S.all(`SELECT s.name, s.sequence, COALESCE(SUM(CASE WHEN o.status = 'open' THEN o.expected_revenue END), 0) / 100.0 AS rev, COUNT(o.id) AS n
    FROM crm_stage s LEFT JOIN opportunity o ON o.stage_id = s.id AND o.status <> 'lost' GROUP BY s.id ORDER BY s.sequence`);
  const seg = S.all("SELECT COALESCE(segment, '—') AS segment, COUNT(*) AS n FROM partner WHERE is_customer = 1 GROUP BY 1 ORDER BY n DESC");
  const lc = S.all("SELECT COALESCE(lifecycle_stage, '—') AS lc, COUNT(*) AS n FROM partner WHERE is_customer = 1 GROUP BY 1");
  const wl = S.get("SELECT SUM(status = 'won') AS won, SUM(status = 'lost') AS lost, SUM(status = 'open') AS open FROM opportunity");
  const reasons = S.all("SELECT lost_reason AS r, COUNT(*) AS n FROM opportunity WHERE status = 'lost' GROUP BY 1 ORDER BY n DESC");
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("CRM dashboard") }] }),
    h("div", { class: "tiles" },
      kpiTile(t("Open pipeline"), fmtMoney(get("pipeline").value, { decimals: 0 }), { sub: get("pipeline").numbers[1][1] + " " + t("weighted") }),
      kpiTile(t("Win rate"), fmtPct(get("win_rate").value), { sub: `${wl.won || 0} ${t("won")} / ${wl.lost || 0} ${t("lost")}` }),
      kpiTile(t("Churn rate"), fmtPct(get("churn").value)),
      kpiTile("NPS", get("nps").value === null ? "—" : get("nps").value.toFixed(0), { sub: t("{n} responses", { n: get("nps").numbers[0][1] }) }),
      kpiTile(t("Customer lifetime value"), get("clv").value === null ? "—" : fmtMoney(get("clv").value, { decimals: 0 }))),
    h("div", { class: "charts2" },
      section(t("Pipeline by stage (expected revenue, MXN)"), chart([{ type: "bar", x: byStage.map((r) => t(r.name)), y: byStage.map((r) => r.rev), marker: { color: PALETTE[0] }, text: byStage.map((r) => `${r.n}`), textposition: "outside" }], {}, { tour: "chart-pipeline" })),
      section(t("Customers by segment"), chart([{ type: "pie", labels: seg.map((r) => r.segment), values: seg.map((r) => r.n), hole: 0.45, marker: { colors: PALETTE } }])),
      section(t("Customer lifecycle"), chart([{ type: "bar", x: lc.map((r) => t(r.lc)), y: lc.map((r) => r.n), marker: { color: PALETTE[1] } }])),
      section(t("Lost reasons"), reasons.length ? chart([{ type: "bar", orientation: "h", y: reasons.map((r) => t(r.r || "—")), x: reasons.map((r) => r.n), marker: { color: PALETTE[4] } }], { margin: { l: 160, r: 16, t: 20, b: 30 } }) : h("p", { class: "muted" }, t("No lost opportunity yet.")))));
}
