/* Import, like a real ERP import screen: upload → choose sheet and what it
 * contains → map columns to fields → Test → fix → Import (all or nothing).
 * Also: download the personal setup workbooks and blank templates. */
import { h, act, notify, download } from "../dom.js?v=dev";
import { t, tr } from "../../core/i18n.js?v=dev";
import { fmtDate, norm } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, section } from "../components.js?v=dev";
import { workbookBytes, readSpreadsheet } from "../xlsx.js?v=dev";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ENTITY_ORDER = ["company", "customers", "products_sales", "opportunities", "suppliers", "products_purchase", "vendor_prices", "products_inventory", "stock", "reorder_rules", "payment_terms"];

function guessEntity(sheetName) {
  return D.SHEET_ENTITY[norm(sheetName)] || null;
}

function selectSheet(ctx, st, name) {
  st.sheet = name;
  st.entity = guessEntity(name) || st.entity || "customers";
  prepare(st);
  ctx.refresh();
}
function prepare(st) {
  st.parsed = D.parseSheet(st.sheets[st.sheet] || [], { header: st.header });
  st.mapping = D.autoMap(st.entity, st.parsed.columns);
  st.policies = {};
  st.test = null;
}

export function importPage(ctx) {
  const S = ctx.S;
  const st = vs("imp", () => ({ fileName: null, sheets: null, sheet: null, entity: null, header: true, parsed: null, mapping: {}, policies: {}, test: null, done: {} }));
  const fileInput = h("input", { type: "file", accept: ".xlsx,.xls,.csv,.ods,.numbers", hidden: true, data: { tour: "import-file" },
    on: { change: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        st.sheets = await readSpreadsheet(f);
        st.fileName = f.name;
        st.done = {};
        const names = Object.keys(st.sheets).filter((n) => n !== "README");
        const first = names.map((n) => [n, guessEntity(n)]).filter(([, e]) => e).sort((a, b) => ENTITY_ORDER.indexOf(a[1]) - ENTITY_ORDER.indexOf(b[1]))[0];
        selectSheet(ctx, st, first ? first[0] : names[0]);
        notify(t("{f} loaded: {n} sheet(s).", { f: f.name, n: names.length }), "success");
      } catch (err) { console.error(err); notify(t("Could not read {f}: {m}", { f: f.name, m: err.message }), "error"); }
      e.target.value = "";
    } } });
  const phaseLocked = S.setting("phase") === "operations";
  if (!st.sheets) {
    return h("div", null,
      controlPanel({ crumbs: [{ label: t("Import") }], buttons: [btn(t("Upload a file"), () => fileInput.click(), { primary: true, tour: "import-upload" }), fileInput,
        btn(t("Setup workbooks"), () => (location.hash = "#/import/workbooks"), { tour: "goto-workbooks" })] }),
      phaseLocked ? h("div", { class: "alert warn" }, t("The company is in operation (simulation started): master data can no longer be imported. Edit records in the app.")) : null,
      h("div", { class: "dropzone", data: { tour: "import-drop" }, on: {
        click: () => fileInput.click(),
        dragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("over"); },
        dragleave: (e) => e.currentTarget.classList.remove("over"),
        drop: (e) => { e.preventDefault(); e.currentTarget.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) { const dt = new DataTransfer(); dt.items.add(f); fileInput.files = dt.files; fileInput.dispatchEvent(new Event("change")); } },
      } }, h("p", { class: "big" }, "📥"), h("p", null, t("Drop an Excel (.xlsx) or CSV file here, or click to choose one.")),
        h("p", { class: "muted small" }, t("Numbers (Mac) users: File → Export To → Excel. CSV files may use comma or semicolon."))),
      section(t("How the import works"), h("ol", null,
        h("li", null, t("Upload your workbook and pick a sheet. Import the sheets in the order of the README: references (codes) must exist before they are used.")),
        h("li", null, t("Check the mapping: each file column → one field of the app (or Do not import).")),
        h("li", null, t("Press Test: nothing is saved, you get one message per problem.")),
        h("li", null, t("Fix the file, or choose what to do with values that cannot be matched (prevent the import, leave empty, skip the row).")),
        h("li", null, t("Press Import: all rows are written in one transaction — if anything fails, nothing is saved.")))));
  }
  const e = D.ENTITIES[st.entity];
  const sheetNames = Object.keys(st.sheets).filter((n) => n !== "README");
  const fieldOptions = [["", t("— Do not import —")], ...e.fields.map((f) => [f.key, t(f.label) + (f.required ? " *" : "")])];
  const runTest = () => act(() => { st.test = D.testImport(S, st.entity, st.parsed, st.mapping, st.policies); ctx.refresh();
    notify(st.test.ok ? t("Everything seems valid: {n} row(s) ready to import.", { n: st.test.importable }) : t("{n} error(s) found. Nothing was imported.", { n: st.test.errorCount }), st.test.ok ? "success" : "error"); });
  const runImport = () => act(() => {
    const test = D.testImport(S, st.entity, st.parsed, st.mapping, st.policies);
    st.test = test;
    if (!test.ok) { ctx.refresh(); notify(t("{n} error(s) found. Nothing was imported.", { n: test.errorCount }), "error"); return; }
    const r = D.runImport(S, test, st.fileName);
    st.done[st.sheet] = r.imported;
    notify(t("{n} record(s) imported from {s}.", { n: r.imported, s: st.sheet }), "success");
    const next = sheetNames.find((n) => !st.done[n] && guessEntity(n) && ENTITY_ORDER.indexOf(guessEntity(n)) > ENTITY_ORDER.indexOf(st.entity));
    if (next) selectSheet(ctx, st, next); else { st.test = null; ctx.refresh(); }
  });
  const errFields = st.test ? [...new Set(st.test.rows.flatMap((r) => r.errors.filter((x) => x.unmatched).map((x) => x.field)))] : [];
  const policyFields = [...new Set([...errFields, ...Object.keys(st.policies)])];
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Import"), href: "#/import" }, { label: st.fileName }],
      buttons: [btn(t("Test"), runTest, { tour: "import-test" }), btn(t("Import"), runImport, { primary: !!st.test?.ok, tour: "import-run" }),
        btn(t("Load another file"), () => fileInput.click(), { small: true }), fileInput,
        btn(t("Close"), () => { delete ctx.view.imp; ctx.refresh(); }, { small: true })] }),
    phaseLocked && e.locked ? h("div", { class: "alert warn" }, t("The company is in operation: this master data can no longer be imported.")) : null,
    h("div", { class: "import-head" },
      h("div", { class: "sheet-tabs", role: "tablist", data: { tour: "import-sheets" } }, sheetNames.map((n) => h("button", { role: "tab", class: ["chip", st.sheet === n && "active", st.done[n] && "done"], data: { tour: `sheet-${n}` }, on: { click: () => selectSheet(ctx, st, n) } }, st.done[n] ? "✓ " : "", n))),
      h("div", { class: "row filters" },
        h("label", null, t("This sheet contains"), " ", h("select", { data: { tour: "import-entity" }, on: { change: (ev) => { st.entity = ev.target.value; prepare(st); ctx.refresh(); } } },
          ENTITY_ORDER.map((id) => h("option", { value: id, selected: id === st.entity }, `${t(D.ENTITIES[id].label)} (${t("session")} ${D.ENTITIES[id].session})`)))),
        h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: st.header, on: { change: (ev) => { st.header = ev.target.checked; prepare(st); ctx.refresh(); } } }), t("First row is a header")),
        h("span", { class: "muted small" }, t("{n} data row(s)", { n: st.parsed.rows.length })))),
    st.test ? testResults(st, policyFields, e, (k, v) => { st.policies[k] = v; st.test = D.testImport(S, st.entity, st.parsed, st.mapping, st.policies); ctx.refresh(); }) : null,
    h("div", { class: "table-wrap" }, h("table", { class: "lines mapping", data: { tour: "import-mapping" } },
      h("thead", null, h("tr", null, h("th", { class: "text" }, t("File column")), h("th", { class: "text" }, t("Example value")), h("th", { class: "text" }, t("Field in the app")))),
      h("tbody", null, st.parsed.columns.map((c) => h("tr", { class: st.mapping[c.index] ? null : "muted" },
        h("td", { class: "text" }, h("b", null, c.name)), h("td", { class: "text" }, String(c.sample instanceof Date ? c.sample.toISOString().slice(0, 10) : c.sample ?? "")),
        h("td", { class: "text" }, h("select", { "aria-label": t("Field for {c}", { c: c.name }), data: { tour: `map-${norm(c.name).replace(/\s+/g, "_")}` }, on: { change: (ev) => { st.mapping[c.index] = ev.target.value || null; st.test = null; ctx.refresh(); } } },
          fieldOptions.map(([v, l]) => h("option", { value: v, selected: (st.mapping[c.index] || "") === v }, l))))))))),
    h("p", { class: "muted small" }, t("Fields marked * are required. A column mapped to the wrong field (e.g. a company name mapped to Name) imports wrong data: check every line.")),
    preview(st));
}

function testResults(st, policyFields, e, setPolicy) {
  const test = st.test;
  const errRows = test.rows.filter((r) => r.errors.length && !r.skip);
  const warnRows = test.rows.filter((r) => r.warnings.length);
  return h("div", { class: ["test-box", test.ok ? "ok" : "bad"], data: { tour: "import-results" } },
    h("p", null, test.ok ? h("b", null, "✓ ", t("Everything seems valid: {n} row(s) ready to import.", { n: test.importable }))
      : h("b", null, "✗ ", t("{n} error(s) found. Nothing was imported.", { n: test.errorCount })), test.skipped ? ` · ${t("{n} row(s) will be skipped", { n: test.skipped })}` : ""),
    test.globalErrors.length ? h("ul", { class: "errs" }, test.globalErrors.map((g) => h("li", null, g))) : null,
    policyFields.length ? h("div", { class: "policies", data: { tour: "import-policies" } }, h("b", null, t("When a value cannot be matched:")), policyFields.map((k) => {
      const f = e.fields.find((x) => x.key === k);
      return h("label", null, t(f?.label || k), " ", h("select", { data: { tour: `policy-${k}` }, on: { change: (ev) => setPolicy(k, ev.target.value) } },
        [["prevent", t("Prevent import")], ["empty", t("Set value as empty")], ["skip", t("Skip the row")]].map(([v, l]) => h("option", { value: v, selected: (st.policies[k] || "prevent") === v, disabled: v === "empty" && f?.required }, l))));
    })) : null,
    errRows.length ? h("div", { class: "table-wrap" }, h("table", { class: "lines errs-table" },
      h("thead", null, h("tr", null, h("th", null, t("Row")), h("th", { class: "text" }, t("Column")), h("th", { class: "text" }, t("Value")), h("th", { class: "text" }, t("Problem")))),
      h("tbody", null, errRows.slice(0, 200).flatMap((r) => r.errors.map((x) => h("tr", null, h("td", null, r.rowNum), h("td", { class: "text" }, x.column || t(x.label || x.field)), h("td", { class: "text" }, x.value === undefined ? "" : String(x.value ?? "")),
        h("td", { class: "text" }, x.message, x.possible?.length ? h("div", { class: "muted small" }, t("Possible values: "), x.possible.slice(0, 15).join(", "), x.possible.length > 15 ? "…" : "") : null))))))) : null,
    warnRows.length ? h("details", { open: !errRows.length }, h("summary", null, t("{n} warning(s) — imported anyway, but check them", { n: warnRows.reduce((s, r) => s + r.warnings.length, 0) })),
      h("ul", { class: "warns" }, warnRows.flatMap((r) => r.warnings.map((w) => h("li", null, `${t("Row")} ${r.rowNum}: ${w.message}`))))) : null);
}

function preview(st) {
  const rows = st.parsed.rows.slice(0, 8);
  if (!rows.length) return null;
  return h("details", { class: "preview" }, h("summary", null, t("Preview of the first rows")),
    h("div", { class: "table-wrap" }, h("table", { class: "mini" }, h("thead", null, h("tr", null, h("th", null, "#"), st.parsed.columns.map((c) => h("th", { class: "text" }, c.name)))),
      h("tbody", null, rows.map((r) => h("tr", null, h("td", null, r.rowNum), st.parsed.columns.map((c) => h("td", { class: "text" }, String(r.cells[c.index] instanceof Date ? r.cells[c.index].toISOString().slice(0, 10) : r.cells[c.index] ?? "")))))))));
}

export function workbooksPage(ctx) {
  const S = ctx.S;
  const c = D.companyInfo(S);
  let ds = null, err = null;
  try { ds = D.generateCompany(c.industry || "furniture", c.student_id || "DEMO", { startDate: S.setting("start_date"), studentName: c.student_name || "" }); }
  catch (e) { err = e.message; }
  const wbs = ds ? D.buildWorkbooks(ds) : null;
  const tpl = D.templateWorkbooks();
  const id = String(c.student_id || "DEMO").replace(/[^A-Za-z0-9_-]+/g, "");
  const imported = S.all("SELECT entity, SUM(rows_imported) AS n FROM import_log GROUP BY entity");
  const done = Object.fromEntries(imported.map((r) => [r.entity, r.n]));
  const card = (part) => {
    const info = D.WORKBOOK_INFO[part];
    return h("div", { class: "wcard", data: { tour: `wb-${part}` } },
      h("h3", null, t(info.title)),
      h("ol", { class: "small" }, info.order.map((s) => { const ent = D.SHEET_ENTITY[norm(s)]; return h("li", null, h("code", { class: "no-i18n", title: "sheet name in the workbook" }, s), done[ent] ? h("span", { class: "ok" }, ` ✓ ${done[ent]}`) : ""); })),
      h("div", { class: "row" },
        wbs ? btn(t("Download my workbook"), () => download(workbookBytes(wbs[part]), `${id}_${info.file}`, XLSX_MIME), { primary: true, tour: `btn-wb-${part}` }) : null,
        btn(t("Blank template"), () => download(workbookBytes(tpl[part]), `template_${info.file}`, XLSX_MIME), { small: true, tour: `btn-tpl-${part}` })));
  };
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Import"), href: "#/import" }, { label: t("Setup workbooks") }], buttons: [btn(t("Go to Import"), () => (location.hash = "#/import"), { primary: true, tour: "goto-import" })] }),
    err ? h("div", { class: "alert error" }, err) : null,
    h("p", null, t("Your workbooks are generated for your company ({c}, {id}): same industry and student ID → same data. They contain a few realistic data problems on purpose: find and fix them with the import Test and the data-quality score.", { c: c.company_name, id: c.student_id || "—" })),
    h("div", { class: "wcards three" }, card("crm"), card("srm"), card("erp")),
    h("p", { class: "muted small" }, t("Excel on Windows/Mac, LibreOffice or Google Sheets can edit them; keep the .xlsx format (Numbers: File → Export To → Excel).")));
}

export function importHistory(ctx) {
  const S = ctx.S;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Import history") }] }),
    listView({ columns: [{ key: "ts_virtual", label: t("Virtual date"), fmt: fmtDate }, { key: "ts_real", label: t("Real time"), fmt: (v) => new Date(v).toLocaleString() },
      { key: "entity", label: t("What"), text: true, fmt: (v) => t(D.ENTITIES[v]?.label || v) }, { key: "file_name", label: t("File"), text: true },
      { key: "rows_imported", label: t("Imported") }, { key: "rows_skipped", label: t("Skipped") }],
    rows: S.all("SELECT * FROM import_log ORDER BY id DESC"), empty: t("Nothing imported yet.") }));
}
