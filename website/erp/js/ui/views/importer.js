/* Import, as in a real ERP: every section has an ⬆ Import button that opens
 * this screen for one kind of record. Download the template (and read its
 * guideline), fill it from the company's raw data, upload it, check the
 * column mapping, Test (nothing saved), fix, Import (all or nothing).
 * The Import hub (#/import) gives the raw-data workbook and every template. */
import { h, act, notify, download } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtDate, norm, toCSV } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, section } from "../components.js?v=dev";
import { workbookBytes, readSpreadsheet } from "../xlsx.js?v=dev";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Where each import lives in the app (the section its ⬆ Import button is on). */
export const IMPORT_HOME = {
  customers: ["Customers", "#/crm/customers"], products_sales: ["Products", "#/products"], opportunities: ["Pipeline", "#/crm"],
  suppliers: ["Vendors", "#/purchase/vendors"], products_purchase: ["Products", "#/products"], vendor_prices: ["Vendor prices", "#/purchase/prices"],
  products_inventory: ["Products", "#/products"], stock: ["Physical inventory", "#/inventory/count"], reorder_rules: ["Reorder rules", "#/inventory/rules"],
  payment_terms: ["Import", "#/import"],
};
/** Which raw-data sheet feeds each import (for the hints). */
const RAW_SOURCE = {
  customers: "Clientes", products_sales: "Catálogo", opportunities: "Oportunidades", suppliers: "Proveedores", products_purchase: "Catálogo",
  vendor_prices: "Lista de precios", products_inventory: "Catálogo", stock: "Conteo físico", reorder_rules: "Mín y máx", payment_terms: "Condiciones de pago",
};

function studentId(S) { return String(D.companyInfo(S).student_id || "DEMO").replace(/[^A-Za-z0-9_-]+/g, ""); }
const fileBase = (id) => `template_${id}`;

export function downloadTemplate(S, id, kind = "xlsx") {
  const sheets = D.templateSheets(S, id);
  if (kind === "csv") {
    const header = Object.values(sheets)[0][0];
    download(toCSV([], header), `${fileBase(id)}.csv`, "text/csv;charset=utf-8");
  } else download(workbookBytes(sheets), `${fileBase(id)}.xlsx`, XLSX_MIME);
}
export function downloadRawData(S) {
  const c = D.companyInfo(S);
  const ds = D.generateCompany(c.industry || "furniture", c.student_id || "DEMO", { startDate: S.setting("start_date"), studentName: c.student_name || "", companyName: c.company_name || "" });
  download(workbookBytes(D.rawDataWorkbook(ds)), `${studentId(S)}_raw_data.xlsx`, XLSX_MIME);
}

function importedCounts(S) {
  return Object.fromEntries(S.all("SELECT entity, SUM(rows_imported) AS n FROM import_log GROUP BY entity").map((r) => [r.entity, r.n]));
}

// ── hub ──────────────────────────────────────────────────────────────────
export function importHub(ctx) {
  const S = ctx.S;
  const c = D.companyInfo(S);
  const done = importedCounts(S);
  const phaseLocked = S.setting("phase") === "operations";
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Import") }], buttons: [btn("⬇ " + t("My raw data (.xlsx)"), () => act(() => downloadRawData(S)), { primary: true, tour: "btn-raw-data" }),
      btn(t("Import history"), () => (location.hash = "#/import/history"), { small: true })] }),
    phaseLocked ? h("div", { class: "alert warn" }, t("The company is in operation (simulation started): master data can no longer be imported. Edit records in the app.")) : null,
    h("div", { class: "wcards" },
      h("div", { class: "wcard primary", data: { tour: "raw-card" } },
        h("h2", null, "📒 ", t("Your raw data")),
        h("p", null, t("One Excel workbook with the spreadsheets {c} used before the ERP: customers, catalog, opportunities, suppliers, price list, stock count, min/max. It is generated for your industry and student ID ({id}).", { c: c.company_name, id: c.student_id || "—" })),
        h("p", { class: "small muted" }, t("Its column names and formats do not match the ERP's, and it contains a few real-life errors. Moving it into the templates is part of the work.")),
        btn("⬇ " + t("Download my raw data"), () => act(() => downloadRawData(S)), { primary: true, tour: "btn-raw-data-2" })),
      h("div", { class: "wcard" },
        h("h2", null, "🧭 ", t("How to import")),
        h("ol", { class: "small" },
          h("li", null, t("Open the section (e.g. CRM → Customers) and click ⬆ Import.")),
          h("li", null, t("Download the template and read its Guideline sheet: columns, formats, accepted values.")),
          h("li", null, t("Fill the template from your raw data (copy, rename, convert values) and save it as .xlsx or .csv.")),
          h("li", null, t("Upload it, check the column mapping, press Test, fix what it reports, then Import.")),
          h("li", null, t("Follow the order below: a reference (a customer of an opportunity, a product of a price) must exist before it is used."))))),
    h("h2", null, t("Imports, in order")),
    h("div", { class: "table-wrap" }, h("table", { class: "list", data: { tour: "import-list" } },
      h("thead", null, h("tr", null, h("th", null, "#"), h("th", { class: "text" }, t("What")), h("th", { class: "text" }, t("Raw data sheet")), h("th", { class: "text" }, t("Section")), h("th", { class: "text" }, t("Template")), h("th", null, t("Imported")), h("th", null, ""))),
      h("tbody", null, D.IMPORT_ORDER.map((id, i) => {
        const [sec, href] = IMPORT_HOME[id];
        return h("tr", { data: { tour: `imp-row-${id}` } },
          h("td", null, i + 1),
          h("td", { class: "text" }, h("b", null, t(D.ENTITIES[id].label))),
          h("td", { class: "text" }, h("code", { class: "no-i18n" }, RAW_SOURCE[id])),
          h("td", { class: "text" }, h("a", { href }, t(sec))),
          h("td", { class: "text" }, btn("xlsx", () => downloadTemplate(S, id, "xlsx"), { small: true, tour: `tpl-xlsx-${id}` }), " ", btn("csv", () => downloadTemplate(S, id, "csv"), { small: true, tour: `tpl-csv-${id}` })),
          h("td", null, done[id] ? h("span", { class: "ok" }, `✓ ${done[id]}`) : "—"),
          h("td", null, btn(t("Import") + " →", () => (location.hash = `#/import/${id}`), { small: true, primary: !done[id], tour: `goto-import-${id}` })));
      })))),
    h("p", { class: "muted small" }, t("Excel on Windows/Mac, LibreOffice or Google Sheets can edit the files; save as .xlsx or .csv (Numbers: File → Export To → Excel). CSV files may use comma or semicolon.")));
}

// ── import screen for one kind of record ─────────────────────────────────
function prepare(st) {
  st.parsed = D.parseSheet(st.sheets[st.sheet] || [], { header: st.header });
  st.mapping = D.autoMap(st.entity, st.parsed.columns);
  st.policies = {};
  st.test = null;
}

function guideline(S, id, { again = false } = {}) {
  const e = D.ENTITIES[id];
  const needs = (D.IMPORT_NEEDS[id] || []).filter((n) => !S.val("SELECT COUNT(*) FROM import_log WHERE entity = ?", [n]));
  const rows = D.templateSheets(S, id)[t("Guideline")].slice(5);
  const tour = (x) => (again ? null : x); // the copy under a loaded file has no tour ids
  return h("section", { class: "section", data: { tour: tour("import-guideline") } },
    h("h3", null, t("Template and guideline")),
    h("div", { class: "row wrap" },
      btn("⬇ " + t("Template (.xlsx)"), () => downloadTemplate(S, id, "xlsx"), { primary: true, tour: tour("btn-template") }),
      btn("⬇ " + t("Template (.csv)"), () => downloadTemplate(S, id, "csv"), { tour: tour("btn-template-csv") }),
      h("span", { class: "muted small" }, t("Fill it from the sheet {s} of your raw data.", { s: RAW_SOURCE[id] }), " ", h("a", { href: "#/import" }, t("Raw data and all templates")))),
    needs.length ? h("div", { class: "alert warn small" }, t("Import {x} first: this file refers to them.", { x: needs.map((n) => t(D.ENTITIES[n].label)).join(", ") })) : null,
    h("details", { open: true }, h("summary", null, t("Columns of the template ({n})", { n: e.fields.length })),
      h("div", { class: "table-wrap" }, h("table", { class: "mini guide-table" },
        h("thead", null, h("tr", null, [t("Column"), t("Field in the app"), t("Required"), t("Format and accepted values"), t("Example")].map((x) => h("th", { class: "text" }, x)))),
        h("tbody", null, rows.map((r) => h("tr", null, h("td", { class: "text" }, h("code", { class: "no-i18n" }, r[0])), h("td", { class: "text" }, r[1]), h("td", { class: "text" }, r[2] ? h("b", null, r[2]) : ""), h("td", { class: "text small" }, r[3]), h("td", { class: "text no-i18n" }, String(r[4] ?? "")))))))));
}

export function importEntity(ctx, m) {
  const S = ctx.S;
  const id = m[1];
  const e = D.ENTITIES[id];
  if (!e) return h("div", { class: "empty" }, t("Page not found."), " ", h("a", { href: "#/import" }, t("Import")));
  const [sec, href] = IMPORT_HOME[id];
  const st = vs(`imp.${id}`, () => ({ entity: id, fileName: null, sheets: null, sheet: null, header: true, parsed: null, mapping: {}, policies: {}, test: null, last: null }));
  const loadFile = async (f) => {
    try {
      st.sheets = await readSpreadsheet(f);
      st.fileName = f.name;
      const names = Object.keys(st.sheets).filter((n) => !/^(readme|guideline|guía|léeme)$/i.test(n));
      st.sheet = names.find((n) => norm(n) === norm(e.sheet)) || names[0];
      prepare(st);
      ctx.refresh();
      notify(t("{f} loaded: {n} sheet(s).", { f: f.name, n: names.length }), "success");
    } catch (err) { console.error(err); notify(t("Could not read {f}: {m}", { f: f.name, m: err.message }), "error"); }
  };
  const fileInput = h("input", { type: "file", accept: ".xlsx,.xls,.csv,.ods,.numbers,.txt", hidden: true, data: { tour: "import-file" },
    on: { change: async (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) await loadFile(f); } } });
  const phaseLocked = S.setting("phase") === "operations" && e.locked;
  const crumbs = [{ label: t(sec), href }, { label: t("Import: {x}", { x: t(e.label) }) }];
  const last = st.last ? h("div", { class: "alert success", data: { tour: "import-done" } }, "✓ ", t("{n} record(s) imported from {s}.", { n: st.last.n, s: st.last.file }), " ", h("a", { href }, t("Back to {x}", { x: t(sec) }))) : null;
  if (!st.sheets) {
    return h("div", null,
      controlPanel({ crumbs, buttons: [btn("⬆ " + t("Upload a file"), () => fileInput.click(), { primary: true, tour: "import-upload" }), fileInput] }),
      phaseLocked ? h("div", { class: "alert warn" }, t("The company is in operation: this master data can no longer be imported.")) : null,
      last,
      guideline(S, id),
      h("div", { class: "dropzone", data: { tour: "import-drop" }, on: {
        click: () => fileInput.click(),
        dragover: (ev) => { ev.preventDefault(); ev.currentTarget.classList.add("over"); },
        dragleave: (ev) => ev.currentTarget.classList.remove("over"),
        drop: (ev) => { ev.preventDefault(); ev.currentTarget.classList.remove("over"); const f = ev.dataTransfer.files[0]; if (f) loadFile(f); },
      } }, h("p", { class: "big" }, "📥"), h("p", null, t("Drop your filled template (.xlsx or .csv) here, or click to choose it.")),
        h("p", { class: "muted small" }, t("Numbers (Mac) users: File → Export To → Excel. CSV files may use comma or semicolon."))),
      section(t("How the import works"), h("ol", null,
        h("li", null, t("Check the mapping: each file column → one field of the app (or Do not import).")),
        h("li", null, t("Press Test: nothing is saved, you get one message per problem.")),
        h("li", null, t("Fix the file, or choose what to do with values that cannot be matched (prevent the import, leave empty, skip the row).")),
        h("li", null, t("Press Import: all rows are written in one transaction — if anything fails, nothing is saved.")))));
  }
  const sheetNames = Object.keys(st.sheets).filter((n) => !/^(readme|guideline|guía|léeme)$/i.test(n));
  const fieldOptions = [["", t("— Do not import —")], ...e.fields.map((f) => [f.key, t(f.label) + (f.required ? " *" : "")])];
  const runTest = () => act(() => { st.test = D.testImport(S, id, st.parsed, st.mapping, st.policies); ctx.refresh();
    notify(st.test.ok ? t("Everything seems valid: {n} row(s) ready to import.", { n: st.test.importable }) : t("{n} error(s) found. Nothing was imported.", { n: st.test.errorCount }), st.test.ok ? "success" : "error"); });
  const runImport = () => act(() => {
    const test = D.testImport(S, id, st.parsed, st.mapping, st.policies);
    st.test = test;
    if (!test.ok) { ctx.refresh(); notify(t("{n} error(s) found. Nothing was imported.", { n: test.errorCount }), "error"); return; }
    const r = D.runImport(S, test, st.fileName);
    notify(t("{n} record(s) imported from {s}.", { n: r.imported, s: st.fileName }), "success");
    Object.assign(st, { sheets: null, sheet: null, parsed: null, test: null, last: { n: r.imported, file: st.fileName } });
    ctx.refresh();
  });
  const errFields = st.test ? [...new Set(st.test.rows.flatMap((r) => r.errors.filter((x) => x.unmatched).map((x) => x.field)))] : [];
  const policyFields = [...new Set([...errFields, ...Object.keys(st.policies)])];
  return h("div", null,
    controlPanel({ crumbs: [...crumbs.slice(0, 1), { label: t("Import: {x}", { x: t(e.label) }), href: `#/import/${id}` }, { label: st.fileName }],
      buttons: [btn(t("Test"), runTest, { tour: "import-test" }), btn(t("Import"), runImport, { primary: !!st.test?.ok, tour: "import-run" }),
        btn(t("Load another file"), () => fileInput.click(), { small: true }), fileInput,
        btn(t("Cancel"), () => { Object.assign(st, { sheets: null, sheet: null, parsed: null, test: null }); ctx.refresh(); }, { small: true, tour: "import-cancel" })] }),
    phaseLocked ? h("div", { class: "alert warn" }, t("The company is in operation: this master data can no longer be imported.")) : null,
    h("div", { class: "import-head" },
      sheetNames.length > 1 ? h("div", { class: "sheet-tabs", role: "tablist", data: { tour: "import-sheets" } }, h("span", { class: "muted small" }, t("Sheet:")), sheetNames.map((n) => h("button", { role: "tab", class: ["chip", st.sheet === n && "active"], data: { tour: `sheet-${n}` }, on: { click: () => { st.sheet = n; prepare(st); ctx.refresh(); } } }, n))) : null,
      h("div", { class: "row filters" },
        h("label", { class: "checkbox inline" }, h("input", { type: "checkbox", checked: st.header, on: { change: (ev) => { st.header = ev.target.checked; prepare(st); ctx.refresh(); } } }), t("First row is a header")),
        h("span", { class: "muted small" }, t("{n} data row(s)", { n: st.parsed.rows.length })))),
    st.test ? testResults(st, policyFields, e, (k, v) => { st.policies[k] = v; st.test = D.testImport(S, id, st.parsed, st.mapping, st.policies); ctx.refresh(); }) : null,
    h("div", { class: "table-wrap" }, h("table", { class: "lines mapping", data: { tour: "import-mapping" } },
      h("thead", null, h("tr", null, h("th", { class: "text" }, t("File column")), h("th", { class: "text" }, t("Example value")), h("th", { class: "text" }, t("Field in the app")))),
      h("tbody", null, st.parsed.columns.map((c) => h("tr", { class: st.mapping[c.index] ? null : "muted" },
        h("td", { class: "text no-i18n" }, h("b", null, c.name)), h("td", { class: "text no-i18n" }, String(c.sample instanceof Date ? c.sample.toISOString().slice(0, 10) : c.sample ?? "")),
        h("td", { class: "text" }, h("select", { "aria-label": t("Field for {c}", { c: c.name }), data: { tour: `map-${norm(c.name).replace(/\s+/g, "_")}` }, on: { change: (ev) => { st.mapping[c.index] = ev.target.value || null; st.test = null; ctx.refresh(); } } },
          fieldOptions.map(([v, l]) => h("option", { value: v, selected: (st.mapping[c.index] || "") === v }, l))))))))),
    h("p", { class: "muted small" }, t("Fields marked * are required. A column mapped to the wrong field (e.g. a company name mapped to Name) imports wrong data: check every line.")),
    preview(st),
    h("details", { class: "small" }, h("summary", null, t("Template and guideline")), guideline(S, id, { again: true })));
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

export function importHistory(ctx) {
  const S = ctx.S;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Import history") }] }),
    listView({ columns: [{ key: "ts_virtual", label: t("Virtual date"), fmt: fmtDate }, { key: "ts_real", label: t("Real time"), fmt: (v) => new Date(v).toLocaleString() },
      { key: "entity", label: t("What"), text: true, fmt: (v) => t(D.ENTITIES[v]?.label || v) }, { key: "file_name", label: t("File"), text: true },
      { key: "rows_imported", label: t("Imported") }, { key: "rows_skipped", label: t("Skipped") }],
    rows: S.all("SELECT * FROM import_log ORDER BY id DESC"), empty: t("Nothing imported yet.") }));
}
