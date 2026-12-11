/* Analytics: KPI panel (each KPI with its formula and numbers), reports
 * and exports (event log for process mining, star schema for Power BI,
 * raw tables), document flow with replay. */
import { h, act, notify, modal, download } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtNum, fmtPct, toCSV } from "../../core/util.js?v=dev";
import { makeZip } from "../../core/zip.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, kpiTile, section, chart, PALETTE, sel } from "../components.js?v=dev";
import { flowSvg } from "../flowsvg.js?v=dev";

const slug = (S) => `${String(S.setting("student_id") || "company").replace(/[^A-Za-z0-9_-]+/g, "")}`;

export function kpiPanel(ctx) {
  const S = ctx.S;
  const k = D.allKpis(S);
  const open = vs("kpi.open", {});
  const card = (x) => h("div", { class: ["kpi-card", open[x.key] && "open"], data: { tour: `kpi-${x.key}` } },
    h("div", { class: "kpi-top" }, h("span", { class: "tile-label" }, t(x.label)), h("b", { class: "tile-value" }, D.fmtKpi(x))),
    h("button", { class: "linkish small", data: { tour: `kpi-formula-${x.key}` }, on: { click: () => { open[x.key] = !open[x.key]; ctx.refresh(); } } }, open[x.key] ? t("Hide formula") : t("Show formula and numbers")),
    open[x.key] ? h("div", { class: "kpi-detail" }, h("code", null, t(x.formula)), h("table", { class: "mini" }, h("tbody", null, x.numbers.map(([a, b]) => h("tr", null, h("th", { class: "text" }, t(a)), h("td", null, String(b ?? "—"))))))) : null);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("KPI panel") }], buttons: [btn(t("Export star schema"), () => (location.hash = "#/reports/export"), { small: true })] }),
    h("p", { class: "muted" }, t("Period: {a} → {b} ({d} days). Each KPI shows its formula and the numbers used, so you can recompute it by hand (or with the tables of 🗄️ Database).", { a: fmtDate(k.period.from), b: fmtDate(k.period.to), d: k.period.days })),
    k.groups.map((g) => section(t(g.title), h("div", { class: "kpi-grid" }, g.list.map(card)))),
    section(t("OTIF detail"), listView({ columns: [{ key: "number", label: t("Order"), text: true }, { key: "commitment_date", label: t("Commitment date"), fmt: fmtDate }, { key: "ordered", label: t("Ordered") }, { key: "delivered_by_commitment", label: t("Delivered by commitment") }, { key: "otif", label: "OTIF", fmt: (v) => (v ? "✓" : "✗") }], rows: k.otif, empty: t("No order due yet.") })));
}

export function reports(ctx) {
  const S = ctx.S;
  const wc = S.all(`SELECT date, SUM(value) / 100.0 AS inv FROM stock_snapshot GROUP BY date ORDER BY date`);
  const cash = S.all(`SELECT y.date, SUM(CASE WHEN i.type = 'out' THEN y.amount ELSE -y.amount END) / 100.0 AS net FROM payment y JOIN invoice i ON i.id = y.invoice_id GROUP BY y.date ORDER BY y.date`);
  let run = 0;
  const cum = cash.map((r) => ({ date: r.date, v: (run += r.net) }));
  const funnel = S.all(`SELECT s.name, COUNT(o.id) AS n FROM crm_stage s LEFT JOIN opportunity o ON o.stage_id = s.id AND o.status <> 'lost' GROUP BY s.id ORDER BY s.sequence`);
  const ar = S.all(`SELECT CASE WHEN due_date >= ? THEN 'Not due' WHEN julianday(?) - julianday(due_date) <= 15 THEN '1–15 days' WHEN julianday(?) - julianday(due_date) <= 30 THEN '16–30 days' ELSE '> 30 days' END AS bucket,
      SUM(amount_total - amount_paid) / 100.0 AS v FROM invoice WHERE type = 'out' AND state = 'posted' AND payment_state <> 'paid' GROUP BY bucket`, [S.today(), S.today(), S.today()]);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Reports") }], buttons: [btn(t("Exports"), () => (location.hash = "#/reports/export"), { primary: true, tour: "btn-exports" })] }),
    h("div", { class: "charts2" },
      section(t("Inventory value (MXN at cost)"), wc.length ? chart([{ type: "scatter", mode: "lines", x: wc.map((r) => r.date), y: wc.map((r) => r.inv), line: { color: PALETTE[0] } }]) : h("p", { class: "muted" }, t("Advance the clock to collect daily snapshots."))),
      section(t("Cumulative net cash from payments (MXN)"), cum.length ? chart([{ type: "scatter", mode: "lines", x: cum.map((r) => r.date), y: cum.map((r) => r.v), line: { color: PALETTE[1] }, fill: "tozeroy" }]) : h("p", { class: "muted" }, t("No payment yet."))),
      section(t("Pipeline funnel (open + won)"), chart([{ type: "funnel", y: funnel.map((r) => t(r.name)), x: funnel.map((r) => r.n), marker: { color: PALETTE[3] } }], { margin: { l: 100, r: 16, t: 20, b: 30 } })),
      section(t("Receivables ageing (MXN)"), ar.length ? chart([{ type: "bar", x: ar.map((r) => t(r.bucket)), y: ar.map((r) => r.v), marker: { color: PALETTE[2] } }]) : h("p", { class: "muted" }, t("No open receivable.")))));
}

function xlsxBytes(tables) {
  const XLSX = globalThis.XLSX;
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(tables)) XLSX.utils.book_append_sheet(wb, rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([["(empty)"]]), name.slice(0, 31));
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

export function exportsPage(ctx) {
  const S = ctx.S;
  const tables = S.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const tableSel = vs("exp.table", "sale_order");
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const card = (icon, title, text, buttons, tour) => h("div", { class: "wcard", data: { tour } }, h("h3", null, icon, " ", title), h("p", { class: "small muted" }, text), h("div", { class: "row" }, buttons));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Reports"), href: "#/reports" }, { label: t("Exports") }] }),
    h("div", { class: "wcards three" },
      card("⭐", t("Star schema for Power BI"), t("Dimension and fact tables with keys, ready for Power BI or Excel PivotTables. The README lists the relationships to create."), [
        btn(t("Excel workbook (.xlsx)"), () => act(() => { download(xlsxBytes(D.starSchema(S)), `${slug(S)}_star_schema.xlsx`, XLSX_MIME); }), { primary: true, tour: "btn-export-star" }),
        btn(t("CSV files + README (.zip)"), () => act(() => {
          const st = D.starSchema(S);
          const files = Object.entries(st).map(([n, rows]) => ({ name: `${n}.csv`, data: toCSV(rows, rows.length ? Object.keys(rows[0]) : ["empty"]) }));
          files.push({ name: "README.txt", data: D.starSchemaReadme(S) });
          download(makeZip(files), `${slug(S)}_star_schema_csv.zip`, "application/zip");
        }), { tour: "btn-export-star-zip" })], "exp-star"),
      card("⛏️", t("Event log (process mining)"), t("One row per business event: case id, activity, timestamp, resource. Open it in a process-mining tool (e.g. Celonis, Disco, PM4Py) or Excel."), [
        btn(t("Event log (.csv)"), () => act(() => download(D.eventLogCSV(S), `${slug(S)}_event_log.csv`, "text/csv")), { primary: true, tour: "btn-export-eventlog" })], "exp-eventlog"),
      card("🗄️", t("The database itself"), t("Your .eduerp file is a SQLite database: open it with DB Browser for SQLite, DBeaver or Python (sqlite3)."), [
        btn(t("Download .eduerp"), () => ctx.saveProject(true), { tour: "btn-export-db" })], "exp-db"),
      card("📋", t("One table as CSV"), t("Any table, as it is stored (money in cents)."), [
        sel(tables.map((x) => [x, x]), tableSel, (v) => { ctx.view["exp.table"] = v; ctx.refresh(); }, { label: t("Table") }),
        btn(t("Download"), () => act(() => { const rows = S.all(`SELECT * FROM "${tableSel}"`); download(toCSV(rows, rows.length ? Object.keys(rows[0]) : S.all(`PRAGMA table_info("${tableSel}")`).map((c) => c.name)), `${slug(S)}_${tableSel}.csv`, "text/csv"); }), { small: true })], "exp-table")),
    section(t("Power BI relationships"), h("ul", { class: "formulas" }, D.STAR_RELATIONSHIPS.map(([a, b]) => h("li", null, h("code", null, a), " → ", h("code", null, b))))),
    h("p", { class: "muted small" }, t("Power BI Desktop runs on Windows only. On a Mac: use a lab PC or a Windows VM, Power BI in the browser, or Excel PivotTables with the same workbook.")));
}

export function flow(ctx, m, q) {
  const S = ctx.S;
  const docs = [
    ...S.all("SELECT 'sale_order' AS type, id, number AS label, order_date AS d FROM sale_order ORDER BY id DESC LIMIT 60"),
    ...S.all("SELECT 'purchase_order' AS type, id, number AS label, order_date AS d FROM purchase_order ORDER BY id DESC LIMIT 60"),
    ...S.all("SELECT 'opportunity' AS type, id, name AS label, created_at AS d FROM opportunity WHERE id IN (SELECT from_id FROM doc_link WHERE from_type = 'opportunity') ORDER BY id DESC LIMIT 30"),
  ];
  const startKey = vs("flow.start", q.doc || (docs.find((d) => d.type === "sale_order") ? `sale_order:${docs.find((d) => d.type === "sale_order").id}` : ""));
  const [type, id] = startKey ? startKey.split(":") : [null, null];
  const g = D.flowGraph(S, type ? { type, id: Number(id) } : null, { maxNodes: 80 });
  const evs = D.flowEvents(S, g);
  const step = Math.min(vs("flow.step", evs.length), evs.length);
  let visible = null;
  if (step < evs.length) {
    visible = new Set();
    for (const e of evs.slice(0, step)) visible.add(`${e.doc_type}:${e.doc_id}`);
    // payments are logged on their invoice: show a payment once its event has happened
    const done = evs.slice(0, step);
    for (const n of g.nodes) if (n.type === "payment" && done.some((e) => /Payment$/.test(e.command) && e.message.includes(n.label))) visible.add(n.key);
  }
  const cur = step > 0 ? evs[step - 1] : null;
  const box = h("div", { class: "flow-wrap", data: { tour: "flow-graph" } });
  box.innerHTML = g.nodes.length ? flowSvg(g, { visible, highlight: cur ? `${cur.doc_type}:${cur.doc_id}` : null }) : "";
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Document flow") }] }),
    h("div", { class: "row filters" },
      h("label", null, t("Start from"), " ", sel([["", t("— whole company —")], ...docs.map((d) => [`${d.type}:${d.id}`, `${d.label} (${fmtDate(d.d)})`])], startKey, (v) => { ctx.view["flow.start"] = v; delete ctx.view["flow.step"]; ctx.refresh(); }, { tour: "flow-start", label: t("Start from") })),
      h("span", { class: "muted small" }, t("{n} documents, {e} links", { n: g.nodes.length, e: g.edges.length }))),
    g.nodes.length ? [
      h("div", { class: "replay", data: { tour: "flow-replay" } },
        h("button", { class: "icon-btn", "aria-label": t("Step back"), on: { click: () => { ctx.view["flow.step"] = Math.max(0, step - 1); ctx.refresh(); } } }, "⏮"),
        h("input", { type: "range", min: 0, max: evs.length, value: step, "aria-label": t("Replay"), on: { input: (e) => { ctx.view["flow.step"] = Number(e.target.value); ctx.refresh(); } } }),
        h("button", { class: "icon-btn", "aria-label": t("Step forward"), on: { click: () => { ctx.view["flow.step"] = Math.min(evs.length, step + 1); ctx.refresh(); } } }, "⏭"),
        h("span", { class: "small" }, `${step}/${evs.length}`),
        cur ? h("span", { class: "replay-msg" }, h("b", null, fmtDate(cur.ts_virtual)), " ", cur.message) : h("span", { class: "muted small" }, t("Drag the slider to replay how the documents were created, one event at a time."))),
      box,
      h("p", { class: "muted small" }, t("Each arrow is a row in doc_link: the hand-off between modules. Click a document to open it."))]
      : h("div", { class: "empty" }, t("No linked documents yet. Create a quotation from an opportunity, confirm it, and come back.")));
}
