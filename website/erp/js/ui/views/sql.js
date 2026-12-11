/* Database: a table browser (look at the rows behind every screen, follow
 * the links between tables, no SQL needed) and a read-only SQL console. */
import { h, download } from "../dom.js?v=dev";
import { toCSV } from "../../core/util.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney } from "../../core/util.js?v=dev";
import { vs, setVs } from "../ctx.js?v=dev";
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

// ── table browser ────────────────────────────────────────────────────────
const GROUPS = [
  ["Master data", ["partner", "product", "vendor_price", "reorder_rule", "stock_quant", "location", "payment_term", "crm_stage"]],
  ["CRM", ["opportunity", "activity", "nps_response"]],
  ["Sales", ["sale_order", "sale_line"]],
  ["Inventory", ["picking", "move", "stock_snapshot"]],
  ["Purchase", ["purchase_order", "purchase_line"]],
  ["Invoicing", ["invoice", "invoice_line", "payment"]],
  ["Traceability", ["event_log", "doc_link", "edi_message", "decision_log"]],
];
const PAGE = 50;
/** Integer money columns (stored in cents). */
const MONEY = /^(sale_price|cost|price|list_price|unit_price|expected_revenue|value|amount|amount_untaxed|amount_tax|amount_total|amount_paid)$/;
const qi = (n) => `"${String(n).replace(/"/g, '""')}"`;

function tableMeta(S) {
  const names = S.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const meta = {};
  for (const name of names) {
    const fks = S.all(`PRAGMA foreign_key_list(${qi(name)})`);
    meta[name] = {
      name,
      count: S.val(`SELECT COUNT(*) FROM ${qi(name)}`),
      cols: S.all(`PRAGMA table_info(${qi(name)})`).map((c) => {
        const fk = fks.find((f) => f.from === c.name);
        return { name: c.name, type: c.type || "", pk: !!c.pk, fk: fk ? { table: fk.table, to: fk.to || "id" } : null, money: /INT/i.test(c.type) && MONEY.test(c.name) };
      }),
    };
  }
  // who points to whom (for "rows that point to this one")
  for (const m of Object.values(meta)) for (const c of m.cols) if (c.fk && meta[c.fk.table]) (meta[c.fk.table].refs ||= []).push({ table: m.name, col: c.name, to: c.fk.to });
  return meta;
}

function tableList(meta, current) {
  const grouped = new Set(GROUPS.flatMap(([, ts]) => ts));
  const groups = [...GROUPS, ["System", Object.keys(meta).filter((n) => !grouped.has(n))]];
  return h("aside", { class: "schema tb-list", data: { tour: "tb-list" } },
    groups.map(([label, names]) => [
      h("h3", null, t(label)),
      h("ul", null, names.filter((n) => meta[n]).map((n) => h("li", null,
        h("a", { href: `#/sql/tables/${n}`, class: n === current ? "active" : null, data: { tour: `tb-${n}` } }, h("code", null, n)), " ",
        h("span", { class: "muted small" }, meta[n].count)))),
    ]));
}

function cell(S, col, v, st) {
  if (v === null || v === undefined) return h("td", { class: "text" }, h("i", { class: "muted" }, "NULL"));
  if (col.fk) return h("td", { class: "text" }, h("a", { href: `#/sql/tables/${col.fk.table}?${encodeURIComponent(col.fk.to)}=${encodeURIComponent(v)}`, title: t("Open the {t} row this value points to", { t: col.fk.table }) }, String(v), " →"));
  if (col.money && st.money && typeof v === "number") return h("td", { title: t("{v} cents", { v }) }, fmtMoney(v));
  const s = String(v);
  if (typeof v === "number") return h("td", null, s);
  return h("td", { class: "text", title: s.length > 80 ? s : null }, s.length > 80 ? s.slice(0, 78) + "…" : s);
}

export function tables(ctx, m, query = {}) {
  const S = ctx.S;
  const meta = tableMeta(S);
  const name = m[1] || "partner";
  const tm = meta[name];
  if (!tm) return h("div", { class: "empty" }, t("Unknown table {t}.", { t: name }), " ", h("a", { href: "#/sql/tables" }, t("All tables")));
  const st = vs(`sql.tables.${name}`, () => ({ q: "", sort: tm.cols.find((c) => c.pk)?.name || tm.cols[0].name, desc: false, page: 0 }));
  st.money = vs("sql.tables.money", () => ({ on: true })).on;
  const colNames = new Set(tm.cols.map((c) => c.name));
  const filters = Object.entries(query).filter(([k]) => colNames.has(k));
  const where = [], params = [];
  for (const [k, v] of filters) { where.push(`${qi(k)} = ?`); params.push(/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v); }
  if (st.q.trim()) { where.push("(" + tm.cols.map((c) => `CAST(${qi(c.name)} AS TEXT) LIKE ?`).join(" OR ") + ")"); tm.cols.forEach(() => params.push(`%${st.q.trim()}%`)); }
  const W = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const total = S.val(`SELECT COUNT(*) FROM ${qi(name)}${W}`, params);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  st.page = Math.min(st.page, pages - 1);
  const order = colNames.has(st.sort) ? ` ORDER BY ${qi(st.sort)} ${st.desc ? "DESC" : "ASC"}` : "";
  const rows = S.all(`SELECT * FROM ${qi(name)}${W}${order} LIMIT ${PAGE} OFFSET ${st.page * PAGE}`, params);
  const set = (patch) => { Object.assign(st, patch); ctx.refresh(); };
  const hrefWithout = (k) => { const rest = filters.filter(([x]) => x !== k); return `#/sql/tables/${name}` + (rest.length ? "?" + new URLSearchParams(rest) : ""); };
  const sqlText = `SELECT * FROM ${name}${filters.length ? " WHERE " + filters.map(([k, v]) => `${k} = ${/^-?\d+(\.\d+)?$/.test(v) ? v : `'${String(v).replace(/'/g, "''")}'`}`).join(" AND ") : ""} LIMIT 100`;
  const toConsole = () => { setVs("sql.console", { sql: sqlText, res: runQuery(S, sqlText) }); location.hash = "#/sql"; };
  const csv = () => {
    const all = S.all(`SELECT * FROM ${qi(name)}${W}${order}`, params);
    download(toCSV(all, tm.cols.map((c) => c.name)), `${name}.csv`, "text/csv");
  };
  // rows that point to the row on screen (only when one row is shown)
  const one = rows.length === 1 && total === 1 ? rows[0] : null;
  const refs = one ? (tm.refs || []).map((r) => ({ ...r, n: S.val(`SELECT COUNT(*) FROM ${qi(r.table)} WHERE ${qi(r.col)} = ?`, [one[r.to]]) })) : [];

  return h("div", null,
    controlPanel({
      crumbs: [{ label: t("Tables"), href: "#/sql/tables" }, { label: name }],
      buttons: [btn("⬇ CSV", csv, { tour: "tb-csv" }), btn(t("Open in the SQL console"), toConsole, { tour: "tb-console" })],
      search: { value: st.q, onInput: (v) => set({ q: v, page: 0 }) },
    }),
    h("div", { class: "tb-layout" },
      tableList(meta, name),
      h("div", { class: "tb-main", data: { tour: "tb-main" } },
        h("p", { class: "muted small" },
          t("Every screen of the app reads and writes these tables. Click a column to sort; a value with → is a link (foreign key) to a row of another table."), " ",
          h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: st.money, data: { tour: "tb-money" }, on: { change: (e) => setVs("sql.tables.money", { on: e.target.checked }) } }), " ",
            t("Show money in pesos (it is stored in cents)"))),
        filters.length ? h("p", { class: "row wrap small" }, h("span", { class: "muted" }, t("Filter:")),
          filters.map(([k, v]) => h("a", { class: "chip active", href: hrefWithout(k), title: t("Remove the filter") }, `${k} = ${v} ✕`))) : null,
        h("div", { class: "table-wrap tb-table no-i18n" }, h("table", null,
          h("thead", null, h("tr", null, tm.cols.map((c) => h("th", {
            class: ["text", "sortable", st.sort === c.name && "sorted"], tabindex: "0", role: "button", "aria-sort": st.sort === c.name ? (st.desc ? "descending" : "ascending") : "none",
            title: [c.type, c.pk && t("primary key"), c.fk && t("link to {t}.{c}", { t: c.fk.table, c: c.fk.to }), c.money && t("money in cents")].filter(Boolean).join(" · "),
            on: { click: () => set({ sort: c.name, desc: st.sort === c.name ? !st.desc : false, page: 0 }), keydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); set({ sort: c.name, desc: st.sort === c.name ? !st.desc : false, page: 0 }); } } },
          }, c.pk ? "🔑 " : "", c.name, st.sort === c.name ? (st.desc ? " ▼" : " ▲") : "",
            h("div", { class: "col-type" }, c.fk ? `→ ${c.fk.table}` : (c.type || "").toLowerCase()))))),
          h("tbody", null, rows.length ? rows.map((r) => h("tr", null, tm.cols.map((c) => cell(S, c, r[c.name], st))))
            : h("tr", null, h("td", { class: "text muted", colspan: tm.cols.length }, t("No row.")))))),
        h("div", { class: "row small tb-pager" },
          h("span", { class: "muted" }, total ? t("Rows {a}–{b} of {n}", { a: st.page * PAGE + 1, b: st.page * PAGE + rows.length, n: total }) : t("{n} row(s)", { n: 0 })),
          btn("‹", () => set({ page: st.page - 1 }), { small: true, disabled: st.page === 0, title: t("Previous page"), tour: "tb-prev" }),
          h("span", null, `${st.page + 1} / ${pages}`),
          btn("›", () => set({ page: st.page + 1 }), { small: true, disabled: st.page >= pages - 1, title: t("Next page"), tour: "tb-next" })),
        refs.length ? h("div", { class: "section", data: { tour: "tb-refs" } },
          h("h3", null, t("Rows that point to this one")),
          h("p", { class: "row wrap" }, refs.map((r) => h("a", { class: ["chip", !r.n && "muted"], href: `#/sql/tables/${r.table}?${encodeURIComponent(r.col)}=${encodeURIComponent(one[r.to])}` }, `${r.table}.${r.col}`, " ", h("b", null, r.n))))) : null)));
}
