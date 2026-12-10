/* SQL: a read-only console on the company database, the schema, sample
 * queries, and the graded SQL sets (A: master data, B: KPIs). */
import { h, act, notify, download } from "../dom.js?v=dev";
import { toCSV } from "../../core/util.js?v=dev";
import { t, tr } from "../../core/i18n.js?v=dev";
import { fmtDate } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn } from "../components.js?v=dev";

const SAMPLES = [
  ["Customers and their open pipeline", "SELECT p.name, COUNT(o.id) AS opportunities, SUM(o.expected_revenue) / 100.0 AS pipeline\nFROM partner p LEFT JOIN opportunity o ON o.partner_id = p.id AND o.status = 'open'\nWHERE p.is_customer = 1\nGROUP BY p.id ORDER BY pipeline DESC"],
  ["Stock, reserved and reorder rule", "SELECT pr.code, q.on_hand, r.min_qty, r.max_qty\nFROM product pr JOIN stock_quant q ON q.product_id = pr.id\nLEFT JOIN reorder_rule r ON r.product_id = pr.id\nORDER BY pr.code"],
  ["A sales order and its delivery (join across modules)", "SELECT o.number, o.state, k.number AS delivery, k.state AS delivery_state, k.scheduled_date, k.done_date\nFROM sale_order o LEFT JOIN picking k ON k.origin_type = 'sale_order' AND k.origin_id = o.id\nORDER BY o.id"],
  ["Document links (the hand-offs)", "SELECT relation, from_type, from_id, to_type, to_id FROM doc_link ORDER BY id"],
  ["Last 20 events", "SELECT ts_virtual, actor, command, doc_number, message FROM event_log ORDER BY id DESC LIMIT 20"],
  ["Unpaid invoices", "SELECT number, type, due_date, (amount_total - amount_paid) / 100.0 AS due\nFROM invoice WHERE state = 'posted' AND payment_state <> 'paid' ORDER BY due_date"],
];

function resultTable(res) {
  if (!res) return null;
  if (res.error) return h("div", { class: "alert error", data: { tour: "sql-error" } }, res.error);
  if (!res.columns.length) return h("p", { class: "muted" }, t("No result."));
  return h("div", null,
    h("p", { class: "muted small" }, t("{n} row(s)", { n: res.rows.length }), res.truncated ? " — " + t("only the first 2000 shown") : "", ` · ${res.ms} ms`),
    h("div", { class: "table-wrap sql-result", data: { tour: "sql-result" } }, h("table", null,
      h("thead", null, h("tr", null, res.columns.map((c) => h("th", { class: "text" }, c)))),
      h("tbody", null, res.rows.map((r) => h("tr", null, r.map((v) => h("td", { class: typeof v === "number" ? null : "text" }, v === null ? h("i", { class: "muted" }, "NULL") : String(v)))))))));
}

function runQuery(S, sql) {
  const t0 = performance.now();
  try { const r = S.query(sql); return { ...r, ms: Math.round(performance.now() - t0) }; }
  catch (e) { return { error: e.message.replace(/^Error: /, "") }; }
}

function editor(value, onChange, onRun, { tour = "sql-editor", rows = 7 } = {}) {
  return h("textarea", { class: "sql-editor", rows, spellcheck: "false", value, "aria-label": t("SQL query"), data: { tour },
    on: { input: (e) => onChange(e.target.value), keydown: (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); onRun(); } } } });
}

export function schemaPanel(S, onPick) {
  const tables = S.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return h("aside", { class: "schema", data: { tour: "sql-schema" } }, h("h3", null, t("Tables")),
    tables.map(({ name }) => h("details", null, h("summary", null, h("code", null, name), " ", h("span", { class: "muted small" }, S.val(`SELECT COUNT(*) FROM "${name}"`))),
      h("ul", null, S.all(`PRAGMA table_info("${name}")`).map((c) => h("li", null, h("button", { class: "linkish", on: { click: () => onPick(c.name) } }, c.name), " ", h("span", { class: "muted small" }, c.type, c.pk ? " PK" : "")))),
      S.all(`PRAGMA foreign_key_list("${name}")`).map((f) => h("div", { class: "small muted" }, `${f.from} → ${f.table}.${f.to}`)))));
}

export function console_(ctx) {
  const S = ctx.S;
  const st = vs("sql.console", () => ({ sql: "SELECT code, name, sale_price / 100.0 AS price FROM product ORDER BY code", res: null }));
  const run = () => { st.res = runQuery(S, st.sql); ctx.refresh(); };
  const ed = editor(st.sql, (v) => { st.sql = v; }, run);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("SQL console") }], buttons: [btn(t("Run") + " ▶", run, { primary: true, tour: "sql-run" })] }),
    h("p", { class: "muted small" }, t("Read-only: SELECT queries on your company's database (money is stored in cents: divide by 100.0). Ctrl/⌘ + Enter runs the query.")),
    h("div", { class: "sql-layout" },
      h("div", null, ed,
        h("div", { class: "row wrap small" }, h("span", { class: "muted" }, t("Examples:")), SAMPLES.map(([l, q]) => h("button", { class: "chip", on: { click: () => { st.sql = q; st.res = runQuery(S, q); ctx.refresh(); } } }, t(l))),
          btn("⬇ CSV", () => { if (!st.res?.columns?.length) return; download(toCSV(st.res.rows.map((r) => Object.fromEntries(st.res.columns.map((c, i) => [c, r[i]]))), st.res.columns), "query.csv", "text/csv"); }, { small: true })),
        resultTable(st.res)),
      schemaPanel(S, (name) => { ed.setRangeText(name, ed.selectionStart, ed.selectionEnd, "end"); st.sql = ed.value; ed.focus(); })));
}

export function sqlSet(ctx, m) {
  const S = ctx.S;
  const setId = m[1].toUpperCase();
  const set = D.SQL_SETS[setId];
  if (!set) return h("div", { class: "empty" }, t("Unknown SQL set."));
  const saved = Object.fromEntries(S.all("SELECT * FROM sql_answer WHERE set_id = ?", [setId]).map((r) => [r.question_id, r]));
  const st = vs(`sqlset.${setId}`, () => Object.fromEntries(set.questions.map((q) => [q.id, { sql: saved[q.id]?.query || "", res: null }])));
  const n = Object.keys(saved).length;
  return h("div", null,
    controlPanel({ crumbs: [{ label: tr(set.title) }] }),
    h("p", null, t("{n} of {m} answers saved.", { n, m: set.questions.length }), " ", h("span", { class: "muted small" }, t("Your saved queries are stored in your company file (table sql_answer). Your instructor re-runs them on your data and compares the result with the answer key: column names and row order do not matter, values do."))),
    set.questions.map((q) => {
      const s = st[q.id];
      const run = () => { s.res = runQuery(S, s.sql); ctx.refresh(); };
      const isSaved = saved[q.id] && saved[q.id].query === s.sql;
      return h("section", { class: "section sqlq", data: { tour: `sqlq-${q.id}` } },
        h("h3", null, q.id, " ", isSaved ? h("span", { class: "badge badge-green" }, t("saved {d}", { d: fmtDate(saved[q.id].saved_at) })) : saved[q.id] ? h("span", { class: "badge badge-orange" }, t("changed, not saved")) : null),
        h("p", null, tr(q.q)),
        h("details", { class: "small muted" }, h("summary", null, t("Hint")), h("code", null, q.hint)),
        editor(s.sql, (v) => { s.sql = v; }, run, { tour: `sql-editor-${q.id}`, rows: 5 }),
        h("div", { class: "row" }, btn(t("Run") + " ▶", run, { small: true, tour: `sql-run-${q.id}` }),
          btn(t("Save answer"), () => act(() => {
            if (!s.sql.trim()) { notify(t("Write a query first."), "error"); return; }
            const r = runQuery(S, s.sql);
            if (r.error) { s.res = r; ctx.refresh(); notify(t("Fix the error before saving."), "error"); return; }
            D.saveSqlAnswer(S, setId, q.id, s.sql.trim()); s.sql = s.sql.trim(); s.res = r; notify(t("Answer {q} saved", { q: q.id }), "success");
          }), { small: true, primary: true, tour: `sql-save-${q.id}` })),
        resultTable(s.res));
    }));
}
