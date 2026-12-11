/* Import tool modelled on a real ERP import screen:
 *   1. upload a sheet (xlsx or csv)  2. map file columns to app fields
 *   3. Test (row-level messages, nothing saved)  4. Import (one transaction:
 *   all or nothing). References are by code; when a value cannot be matched
 *   the student chooses per field: prevent import / set empty / skip row. */
import { UserError, norm, toCents, toISODate, isEmail } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, withActor } from "./core.js?v=dev";
import { savePartner, saveProduct, saveVendorPrice, saveReorderRule, setCounted, LIFECYCLE } from "./master.js?v=dev";
import { createOpportunity, updateOpportunity } from "./crm.js?v=dev";

const ref = (table, opts = {}) => ({ table, by: ["code", "name"], ...opts });

/** Field types: text, email, int, number, money (pesos → cents), bool, date, enum, ref, pct (0–100 → 0–1). */
export const ENTITIES = {
  customers: {
    label: "Customers", sheet: "Customers", key: "code", locked: true,
    fields: [
      { key: "code", label: "Code", type: "text", required: true, aliases: ["customer code", "ref", "reference", "codigo", "código"] },
      { key: "name", label: "Name", type: "text", required: true, aliases: ["customer", "customer name", "company", "company name", "razon social", "nombre"] },
      { key: "email", label: "Email", type: "email", aliases: ["e-mail", "correo"] },
      { key: "phone", label: "Phone", type: "text", aliases: ["telephone", "telefono", "teléfono"] },
      { key: "city", label: "City", type: "text", aliases: ["ciudad"] },
      { key: "rfc", label: "RFC (tax id)", type: "text", aliases: ["rfc", "tax id", "vat"] },
      { key: "segment", label: "Segment", type: "text", aliases: ["segmento"] },
      { key: "lifecycle_stage", label: "Lifecycle stage", type: "enum", values: LIFECYCLE, aliases: ["lifecycle", "stage"] },
      { key: "demand_avg_week", label: "Average quantity per week", type: "number", min: 0, aliases: ["avg qty week", "avg_qty_week", "avg quantity week", "demand avg week"] },
      { key: "demand_cv", label: "Demand variability (CV)", type: "number", min: 0, aliases: ["variability", "variability cv", "cv", "demand cv"] },
      { key: "payment_delay_days", label: "Payment delay (days)", type: "int", min: 0, aliases: ["payment delay", "payment delay days"] },
      { key: "customer_term_id", label: "Payment term", type: "ref", ref: ref("payment_term"), aliases: ["payment term", "payment terms", "terms"] },
    ],
  },
  products_sales: {
    label: "Products (sales view)", sheet: "Products", key: "code", view: "sales", locked: true,
    fields: [
      { key: "code", label: "Code", type: "text", required: true, aliases: ["product code", "internal reference", "default code", "sku"] },
      { key: "name", label: "Name", type: "text", required: true, aliases: ["product", "product name", "nombre"] },
      { key: "category", label: "Category", type: "text", aliases: ["product category", "categoria", "categoría"] },
      { key: "uom", label: "Unit of measure", type: "text", aliases: ["uom", "unit"] },
      { key: "sale_price", label: "Sale price", type: "money", min: 0, required: true, aliases: ["sales price", "list price", "price", "precio"] },
      { key: "can_sell", label: "Can be sold", type: "bool", aliases: ["sale ok", "can sell"] },
      { key: "demand_weight", label: "Demand weight", type: "number", min: 0, aliases: ["popularity", "weight"] },
    ],
  },
  opportunities: {
    label: "Opportunities", sheet: "Opportunities",
    fields: [
      { key: "name", label: "Opportunity", type: "text", required: true, aliases: ["name", "opportunity name", "title"] },
      { key: "partner_id", label: "Customer", type: "ref", required: true, ref: ref("partner", { where: "is_customer = 1" }), aliases: ["customer code", "customer", "partner"] },
      { key: "expected_revenue", label: "Expected revenue", type: "money", min: 0, aliases: ["revenue", "expected revenue", "amount"] },
      { key: "stage_id", label: "Stage", type: "ref", ref: { table: "crm_stage", by: ["name"] }, aliases: ["stage", "pipeline stage"] },
      { key: "expected_close", label: "Expected closing", type: "date", aliases: ["expected close", "close date", "deadline"] },
    ],
  },
  suppliers: {
    label: "Suppliers", sheet: "Suppliers", key: "code", locked: true,
    fields: [
      { key: "code", label: "Code", type: "text", required: true, aliases: ["supplier code", "vendor code", "ref", "codigo"] },
      { key: "name", label: "Name", type: "text", required: true, aliases: ["supplier", "vendor", "supplier name", "nombre"] },
      { key: "email", label: "Email", type: "email", aliases: ["e-mail", "correo"] },
      { key: "phone", label: "Phone", type: "text", aliases: ["telephone", "telefono"] },
      { key: "city", label: "City", type: "text", aliases: ["ciudad"] },
      { key: "rfc", label: "RFC (tax id)", type: "text", aliases: ["rfc", "tax id"] },
      { key: "kraljic_impact", label: "Kraljic: profit impact (1–5)", type: "int", min: 1, max: 5, aliases: ["kraljic impact", "profit impact", "impact"] },
      { key: "kraljic_risk", label: "Kraljic: supply risk (1–5)", type: "int", min: 1, max: 5, aliases: ["kraljic risk", "supply risk", "risk"] },
      { key: "vendor_term_id", label: "Payment term", type: "ref", ref: ref("payment_term"), aliases: ["payment term", "payment terms", "terms"] },
      { key: "reliability", label: "On-time reliability % (audit)", type: "pct", aliases: ["reliability pct", "reliability", "on time pct", "otd"] },
      { key: "defect_rate", label: "Defect rate % (audit)", type: "pct", aliases: ["defect pct", "defect rate", "defects"] },
    ],
  },
  products_purchase: {
    label: "Products (purchasing view)", sheet: "ProductsPurchasing", view: "purchase", locked: true,
    fields: [
      { key: "id", label: "Product", type: "ref", required: true, ref: ref("product"), aliases: ["product code", "product", "code"] },
      { key: "cost", label: "Cost", type: "money", min: 0, required: true, aliases: ["standard cost", "cost price", "standard price", "costo"] },
      { key: "can_purchase", label: "Can be purchased", type: "bool", aliases: ["purchase ok", "can purchase"] },
    ],
  },
  vendor_prices: {
    label: "Vendor prices", sheet: "VendorPrices", locked: true,
    fields: [
      { key: "vendor_id", label: "Supplier", type: "ref", required: true, ref: ref("partner", { where: "is_vendor = 1" }), aliases: ["supplier code", "vendor code", "supplier", "vendor", "partner"] },
      { key: "product_id", label: "Product", type: "ref", required: true, ref: ref("product"), aliases: ["product code", "product"] },
      { key: "price", label: "Price", type: "money", min: 0, required: true, aliases: ["vendor price", "unit price", "precio"] },
      { key: "min_qty", label: "Minimum quantity", type: "number", min: 0, aliases: ["min qty", "minimum qty", "moq"] },
      { key: "lead_time_days", label: "Lead time (days)", type: "int", min: 0, aliases: ["lead time", "lead time days", "delay", "delivery lead time"] },
    ],
  },
  products_inventory: {
    label: "Products (inventory view)", sheet: "ProductsInventory", view: "inventory", locked: true,
    fields: [
      { key: "id", label: "Product", type: "ref", required: true, ref: ref("product"), aliases: ["product code", "product", "code"] },
      { key: "track_inventory", label: "Track inventory", type: "bool", aliases: ["stock tracked", "storable", "is storable", "track inventory"] },
      { key: "cost_method", label: "Cost method", type: "enum", values: ["standard"], aliases: ["costing method"] },
    ],
  },
  stock: {
    label: "Stock (physical count)", sheet: "Stock",
    fields: [
      { key: "product_id", label: "Product", type: "ref", required: true, ref: ref("product"), aliases: ["product code", "product"] },
      { key: "location_id", label: "Location", type: "ref", ref: ref("location"), aliases: ["location", "warehouse location"] },
      { key: "counted", label: "Counted quantity", type: "number", min: 0, required: true, aliases: ["counted qty", "counted quantity", "quantity", "qty", "inventory quantity"] },
    ],
  },
  reorder_rules: {
    label: "Reorder rules", sheet: "ReorderRules", locked: true,
    fields: [
      { key: "product_id", label: "Product", type: "ref", required: true, ref: ref("product"), aliases: ["product code", "product"] },
      { key: "min_qty", label: "Min", type: "number", min: 0, required: true, aliases: ["min qty", "minimum", "product min qty", "reorder point"] },
      { key: "max_qty", label: "Max", type: "number", min: 0, required: true, aliases: ["max qty", "maximum", "product max qty", "order up to"] },
      { key: "auto", label: "Automatic", type: "bool", aliases: ["auto", "automate", "trigger auto"] },
    ],
  },
  payment_terms: {
    label: "Payment terms", sheet: "PaymentTerms", key: "code", locked: true,
    fields: [
      { key: "code", label: "Code", type: "text", required: true },
      { key: "name", label: "Name", type: "text", required: true },
      { key: "days", label: "Days", type: "int", min: 0, required: true, aliases: ["due days", "net days"] },
    ],
  },
};

/** Template column (row 1 of the template) and an example value, per field. */
const TEMPLATE = {
  customers: { code: ["code", "C001"], name: ["name", "Comercial del Norte SA de CV"], email: ["email", "compras@comnorte.mx"], phone: ["phone", "+52 81 1234 5678"], city: ["city", "Monterrey"],
    rfc: ["rfc", "CNO010203AB1"], segment: ["segment", "Corporate"], lifecycle_stage: ["lifecycle_stage", "prospect"], demand_avg_week: ["avg_qty_week", 4], demand_cv: ["variability_cv", 0.35],
    payment_delay_days: ["payment_delay_days", 30], customer_term_id: ["payment_term", "30D"] },
  products_sales: { code: ["code", "SIL-ERG"], name: ["name", "Silla ergonómica"], category: ["category", "Sillas"], uom: ["uom", "pza"], sale_price: ["sale_price", 4890], can_sell: ["can_sell", 1], demand_weight: ["demand_weight", 1.5] },
  opportunities: { name: ["name", "20 sillas para oficina nueva"], partner_id: ["customer", "C001"], expected_revenue: ["expected_revenue", 97800], stage_id: ["stage", "Qualified"], expected_close: ["expected_close", "2027-02-15"] },
  suppliers: { code: ["code", "V001"], name: ["name", "Maderas del Bajío SA de CV"], email: ["email", "ventas@maderasbajio.mx"], phone: ["phone", "+52 477 123 4567"], city: ["city", "León"], rfc: ["rfc", "MBA990101XY2"],
    kraljic_impact: ["kraljic_impact", 4], kraljic_risk: ["kraljic_risk", 2], vendor_term_id: ["payment_term", "30D"], reliability: ["reliability_pct", 92], defect_rate: ["defect_pct", 1.5] },
  products_purchase: { id: ["product", "SIL-ERG"], cost: ["cost", 2950], can_purchase: ["can_purchase", 1] },
  vendor_prices: { vendor_id: ["supplier", "V001"], product_id: ["product", "SIL-ERG"], price: ["price", 2950], min_qty: ["min_qty", 10], lead_time_days: ["lead_time_days", 7] },
  products_inventory: { id: ["product", "SIL-ERG"], track_inventory: ["track_inventory", 1], cost_method: ["cost_method", "standard"] },
  stock: { product_id: ["product", "SIL-ERG"], location_id: ["location", "WH/Stock"], counted: ["counted_qty", 24] },
  reorder_rules: { product_id: ["product", "SIL-ERG"], min_qty: ["min_qty", 8], max_qty: ["max_qty", 30], auto: ["auto", 0] },
  payment_terms: { code: ["code", "90D"], name: ["name", "90 days"], days: ["days", 90] },
};
for (const [id, cols] of Object.entries(TEMPLATE)) for (const f of ENTITIES[id].fields) [f.col, f.ex] = cols[f.key] || [f.key, ""];

/** The imports in the order references need (a price needs its supplier and product first). */
export const IMPORT_ORDER = ["customers", "products_sales", "opportunities", "suppliers", "products_purchase", "vendor_prices", "products_inventory", "stock", "reorder_rules", "payment_terms"];
/** What must be imported before (references). */
export const IMPORT_NEEDS = {
  opportunities: ["customers"], products_purchase: ["products_sales"], vendor_prices: ["suppliers", "products_sales"],
  products_inventory: ["products_sales"], stock: ["products_sales"], reorder_rules: ["products_sales"],
};

function formatOf(S, f) {
  const lim = [f.min !== undefined ? `≥ ${f.min}` : "", f.max !== undefined ? `≤ ${f.max}` : ""].filter(Boolean).join(", ");
  const base = {
    text: t("Text"), email: t("Email address (name@domain.com)"), int: t("Whole number"), number: t("Number (decimal point or comma)"),
    money: t("Amount in MXN without IVA, e.g. 1250.50 (no currency text)"), bool: t("1 = yes, 0 = no (Yes/No and Sí/No also work)"),
    date: t("Date: yyyy-mm-dd or dd/mm/yyyy"), pct: t("Percentage: 92 means 92 % (0.92 also works)"),
    enum: t("One of: {v}", { v: (f.values || []).join(", ") }),
    ref: t("Code (or exact name) of an existing record"),
  }[f.type] || f.type;
  let values = "";
  if (f.type === "ref" && S) {
    const list = possibleValues(S, f.ref);
    values = list.length ? t("Possible values now: {v}", { v: list.slice(0, 25).join(", ") + (list.length > 25 ? "…" : "") }) : t("None yet: import them first");
  }
  return [base, lim, values].filter(Boolean).join(" · ");
}

/**
 * The import template of one entity: { [sheet]: [header row], Guideline: rows }.
 * The guideline lists each column, whether it is required, the format and
 * the values accepted (read from the open company when S is given).
 */
export function templateSheets(S, entityId) {
  const e = ENTITIES[entityId];
  const needs = (IMPORT_NEEDS[entityId] || []).map((n) => t(ENTITIES[n].label));
  const guide = [
    [t("Import template — {x}", { x: t(e.label) })],
    [t("One row per record. Keep the column names of row 1 (any other name can be matched on the import screen). Do not merge cells or add totals.")],
    needs.length ? [t("References: import {x} first. A reference is the code of the record (or its exact name).", { x: needs.join(", ") })] : [""],
    [""],
    [t("Column"), t("Field in the app"), t("Required"), t("Format and accepted values"), t("Example")],
    ...e.fields.map((f) => [f.col, t(f.label), f.required ? t("yes") : "", formatOf(S, f), f.ex]),
  ];
  return { [e.sheet]: [e.fields.map((f) => f.col)], [t("Guideline")]: guide };
}


// ── parsing and mapping ──────────────────────────────────────────────────
/** aoa = array of arrays (first row = header if header=true). */
export function parseSheet(aoa, { header = true } = {}) {
  const rows = (aoa || []).filter((r) => r && r.some((c) => c !== null && c !== undefined && String(c).trim() !== ""));
  if (!rows.length) return { columns: [], rows: [] };
  const width = Math.max(...rows.map((r) => r.length));
  const head = header ? rows[0] : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  const data = header ? rows.slice(1) : rows;
  const columns = Array.from({ length: width }, (_, i) => ({
    index: i,
    name: String(head[i] ?? `Column ${i + 1}`).trim() || `Column ${i + 1}`,
    sample: data.length ? data[0][i] ?? "" : "",
  }));
  return { columns, rows: data.map((cells, i) => ({ rowNum: i + (header ? 2 : 1), cells })) };
}

/** Map each file column to the field whose key, label or alias matches its name. */
export function autoMap(entityId, columns) {
  const e = ENTITIES[entityId];
  const mapping = {};
  for (const c of columns) {
    const n = norm(c.name);
    const f = e.fields.find((f) => norm(f.col || f.key) === n || norm(f.key) === n || norm(f.label) === n) || e.fields.find((f) => (f.aliases || []).some((a) => norm(a) === n));
    mapping[c.index] = f ? f.key : null;
  }
  return mapping;
}

// ── conversion ───────────────────────────────────────────────────────────
const TRUE = ["1", "true", "yes", "y", "si", "sí", "x", "verdadero"];
const FALSE = ["0", "false", "no", "n", "falso", ""];

function refCandidates(S, r) {
  return S.all(`SELECT * FROM ${r.table}${r.where ? ` WHERE ${r.where}` : ""}`);
}
function findRef(S, r, raw) {
  const v = String(raw).trim();
  const rows = refCandidates(S, r);
  for (const by of r.by) {
    const hit = rows.find((x) => x[by] !== null && x[by] !== undefined && norm(x[by]) === norm(v));
    if (hit) return hit;
  }
  return null;
}
function possibleValues(S, r) {
  return refCandidates(S, r).map((x) => x[r.by[0]]).filter(Boolean);
}

/** Convert one cell. Returns { value } or { error, possible? }. Empty → { value: null }. */
export function convert(S, field, raw) {
  const empty = raw === null || raw === undefined || String(raw).trim() === "";
  if (empty) return field.required ? { error: t("Field \"{f}\" is required", { f: t(field.label) }) } : { value: null };
  const s = String(raw).trim();
  const num = () => (typeof raw === "number" ? raw : Number(s.replace(/[$\s]/g, "").replace(/,(?=\d{3}(\D|$))/g, "").replace(",", ".")));
  const range = (n) => {
    if (field.min !== undefined && n < field.min) return t("\"{f}\" must be ≥ {m} (got {v})", { f: t(field.label), m: field.min, v: n });
    if (field.max !== undefined && n > field.max) return t("\"{f}\" must be ≤ {m} (got {v})", { f: t(field.label), m: field.max, v: n });
    return null;
  };
  switch (field.type) {
    case "text": return { value: s };
    case "email": return isEmail(s) ? { value: s } : { error: t("\"{v}\" is not a valid email address", { v: s }) };
    case "number": case "int": case "money": case "pct": {
      const n = num();
      if (!Number.isFinite(n)) return { error: t("\"{v}\" is not a number (field \"{f}\")", { v: s, f: t(field.label) }) };
      if (field.type === "int" && !Number.isInteger(n)) return { error: t("\"{f}\" must be a whole number (got {v})", { f: t(field.label), v: s }) };
      const e = range(n);
      if (e) return { error: e };
      if (field.type === "money") return { value: toCents(n) };
      if (field.type === "pct") {
        if (n < 0 || n > 100) return { error: t("\"{f}\" must be a percentage between 0 and 100", { f: t(field.label) }) };
        return { value: n > 1 ? n / 100 : n };
      }
      return { value: n };
    }
    case "bool": {
      const l = norm(s);
      if (TRUE.includes(l)) return { value: 1 };
      if (FALSE.includes(l)) return { value: 0 };
      return { error: t("\"{v}\" is not yes/no (use 1 or 0)", { v: s }) };
    }
    case "date": {
      const d = toISODate(raw);
      return d ? { value: d } : { error: t("\"{v}\" is not a date (use yyyy-mm-dd)", { v: s }) };
    }
    case "enum": {
      const l = norm(s).replace(/ /g, "_");
      const hit = field.values.find((v) => v === l || norm(v) === norm(s));
      return hit ? { value: hit } : { error: t("\"{v}\" is not a valid value for \"{f}\"", { v: s, f: t(field.label) }), possible: field.values };
    }
    case "ref": {
      const hit = findRef(S, field.ref, raw);
      if (hit) return { value: hit.id };
      return { error: t("No matching record found for \"{v}\" in field \"{f}\"", { v: s, f: t(field.label) }), possible: possibleValues(S, field.ref), unmatched: true };
    }
    default: return { value: s };
  }
}

// ── test ─────────────────────────────────────────────────────────────────
/**
 * Validate without saving. policies: { fieldKey: "prevent" | "empty" | "skip" }
 * for values that cannot be matched. Returns per-row errors and warnings.
 */
export function testImport(S, entityId, parsed, mapping, policies = {}) {
  const e = ENTITIES[entityId];
  if (!e) throw new UserError(`Unknown import ${entityId}`);
  const globalErrors = [];
  const byField = {};
  for (const [col, key] of Object.entries(mapping)) {
    if (!key) continue;
    (byField[key] = byField[key] || []).push(Number(col));
  }
  for (const [key, cols] of Object.entries(byField)) {
    if (cols.length > 1) {
      const f = e.fields.find((x) => x.key === key);
      globalErrors.push(t("Field \"{f}\" is mapped from {n} columns ({cols}). Set the wrong one to \"Do not import\".", { f: t(f.label), n: cols.length, cols: cols.map((c) => parsed.columns[c].name).join(", ") }));
    }
  }
  for (const f of e.fields.filter((x) => x.required)) {
    if (!byField[f.key]) globalErrors.push(t("Required field \"{f}\" is not mapped to any column", { f: t(f.label) }));
  }
  if (S.setting("phase") === "operations" && e.locked) {
    globalErrors.push(t("Master data can no longer be re-imported: the company is in operation (simulation started). Edit the records in the app."));
  }
  const rows = [];
  const seenKeys = new Map();
  for (const r of parsed.rows) {
    const row = { rowNum: r.rowNum, data: {}, errors: [], warnings: [], skip: false };
    for (const f of e.fields) {
      const cols = byField[f.key];
      if (!cols) continue;
      const raw = r.cells[cols[0]];
      const res = convert(S, f, raw);
      if (res.error) {
        const pol = policies[f.key] || "prevent";
        if (res.unmatched && pol === "skip") { row.skip = true; row.warnings.push({ field: f.key, message: res.error + " — " + t("row skipped") }); continue; }
        if ((res.unmatched || f.type === "email" || f.type === "enum") && pol === "empty" && !f.required) { row.data[f.key] = null; row.warnings.push({ field: f.key, message: res.error + " — " + t("value set empty") }); continue; }
        row.errors.push({ field: f.key, label: f.label, column: parsed.columns[cols[0]].name, value: raw, message: res.error, possible: res.possible || null, unmatched: !!res.unmatched || f.type === "email" || f.type === "enum" });
      } else row.data[f.key] = res.value;
    }
    if (!row.skip) rowChecks(S, entityId, row, seenKeys);
    rows.push(row);
  }
  const errorCount = rows.reduce((s, r) => s + (r.skip ? 0 : r.errors.length), 0) + globalErrors.length;
  return {
    entity: entityId, rows, globalErrors, errorCount,
    warningCount: rows.reduce((s, r) => s + r.warnings.length, 0),
    importable: rows.filter((r) => !r.skip && !r.errors.length).length,
    skipped: rows.filter((r) => r.skip).length,
    ok: errorCount === 0,
  };
}

/** Entity-specific checks: duplicates in the file, min ≤ max, price below cost… */
function rowChecks(S, entityId, row, seen) {
  const d = row.data;
  const dup = (key, label) => {
    if (key === null || key === undefined) return;
    const k = norm(key);
    if (seen.has(k)) row.errors.push({ field: label, message: t("Duplicate \"{v}\" in the file (also on row {r})", { v: key, r: seen.get(k) }) });
    else seen.set(k, row.rowNum);
  };
  if (["customers", "suppliers", "products_sales", "payment_terms"].includes(entityId)) dup(d.code, "code");
  if (entityId === "customers" || entityId === "suppliers") {
    const sameName = d.name && S.get("SELECT code FROM partner WHERE lower(name) = lower(?) AND code <> ?", [d.name, d.code || ""]);
    if (sameName) row.warnings.push({ field: "name", message: t("A contact named \"{n}\" already exists with code {c} — duplicate?", { n: d.name, c: sameName.code }) });
    const key = `name:${norm(d.name)}`;
    if (d.name && seen.has(key)) row.warnings.push({ field: "name", message: t("Same name as row {r} — duplicate customer?", { r: seen.get(key) }) });
    else if (d.name) seen.set(key, row.rowNum);
  }
  if (entityId === "products_purchase" && d.id && d.cost !== undefined && d.cost !== null) {
    const p = S.get("SELECT code, sale_price FROM product WHERE id = ?", [d.id]);
    if (p && p.sale_price > 0 && d.cost >= p.sale_price) row.warnings.push({ field: "cost", message: t("{c}: cost {cost} is not below the sale price {price} (negative margin)", { c: p.code, cost: (d.cost / 100).toFixed(2), price: (p.sale_price / 100).toFixed(2) }) });
    dup(d.id, "id");
  }
  if (entityId === "products_inventory" || entityId === "stock" || entityId === "reorder_rules") dup(d.id ?? d.product_id, "product");
  if (entityId === "reorder_rules" && d.min_qty !== undefined && d.max_qty !== undefined && d.min_qty !== null && d.max_qty !== null && d.max_qty < d.min_qty) {
    row.errors.push({ field: "max_qty", message: t("Max ({max}) is smaller than min ({min})", { min: d.min_qty, max: d.max_qty }) });
  }
  if (entityId === "vendor_prices" && d.vendor_id && d.product_id) dup(`${d.vendor_id}|${d.product_id}|${d.min_qty ?? 1}`, "price");
  if (entityId === "opportunities" && d.name && d.partner_id) dup(`${d.name}|${d.partner_id}`, "name");
}

// ── import (one transaction) ─────────────────────────────────────────────
export function runImport(S, test, fileName = "") {
  if (!test.ok) throw new UserError(t("Fix the errors first: the test found {n} error(s). Nothing was imported.", { n: test.errorCount }));
  const e = ENTITIES[test.entity];
  const rows = test.rows.filter((r) => !r.skip && !r.errors.length);
  return S.tx(() => withActor(S, "import", () => {
    let n = 0;
    for (const r of rows) { writeRow(S, test.entity, e, r.data); n++; }
    S.insert("import_log", { ts_virtual: S.today(), ts_real: new Date().toISOString(), entity: test.entity, file_name: fileName, rows_imported: n, rows_skipped: test.skipped });
    logEvent(S, {
      command: "import", message: `Import ${e.label}: ${n} row(s) imported${test.skipped ? `, ${test.skipped} skipped` : ""}${fileName ? ` from ${fileName}` : ""}`,
      payload: { entity: test.entity, rows: n, skipped: test.skipped }, tables: { write: [tableOf(test.entity)] },
    });
    return { imported: n, skipped: test.skipped };
  }));
}

function tableOf(entityId) {
  return { customers: "partner", suppliers: "partner", products_sales: "product", products_purchase: "product", products_inventory: "product", vendor_prices: "vendor_price", stock: "stock_quant", reorder_rules: "reorder_rule", opportunities: "opportunity", payment_terms: "payment_term" }[entityId];
}

function clean(d) { const o = {}; for (const [k, v] of Object.entries(d)) if (v !== undefined) o[k] = v; return o; }

function writeRow(S, entityId, e, d) {
  switch (entityId) {
    case "customers": case "suppliers": {
      const existing = S.get("SELECT * FROM partner WHERE code = ?", [d.code]);
      const flag = entityId === "customers" ? { is_customer: 1 } : { is_vendor: 1 };
      const data = clean({ ...d, ...flag });
      if (!existing) return savePartner(S, { ...data, source: "import" });
      return savePartner(S, data, existing.id);
    }
    case "products_sales": {
      const existing = S.get("SELECT id FROM product WHERE code = ?", [d.code]);
      const data = clean({ can_sell: 1, ...d });
      return saveProduct(S, { ...data, source: "import" }, existing ? existing.id : null, "sales");
    }
    case "products_purchase": case "products_inventory": {
      const { id, ...rest } = d;
      return saveProduct(S, clean(rest), id, e.view);
    }
    case "vendor_prices":
      return saveVendorPrice(S, { ...d, min_qty: d.min_qty ?? 1, lead_time_days: d.lead_time_days ?? 7 });
    case "stock":
      return setCounted(S, d.product_id, d.counted);
    case "reorder_rules":
      return saveReorderRule(S, d);
    case "payment_terms": {
      const ex = S.get("SELECT id FROM payment_term WHERE code = ?", [d.code]);
      if (ex) S.update("payment_term", ex.id, d); else S.insert("payment_term", d);
      return;
    }
    case "opportunities": {
      const ex = S.get("SELECT id FROM opportunity WHERE name = ? AND partner_id = ?", [d.name, d.partner_id]);
      if (ex) return updateOpportunity(S, ex.id, clean({ expected_revenue: d.expected_revenue, expected_close: d.expected_close }));
      return createOpportunity(S, { ...clean(d), source: "import" });
    }
  }
}
