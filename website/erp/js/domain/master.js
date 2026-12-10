/* Master data: company settings, partners (customers / vendors), products
 * (built in three views like an SAP material master: sales, purchasing,
 * inventory), vendor prices, reorder rules and stock counts. */
import { UserError, toCents, isEmail, isISODate } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { DEFAULT_STAGES, DEFAULT_TERMS, APP_VERSION, SCHEMA_VERSION } from "../core/schema.js?v=dev";
import { logEvent, currentActor } from "./core.js?v=dev";

export const LIFECYCLE = ["prospect", "active", "at_risk", "lost"];

/** Fill an empty database with the system rows of a blank company. */
export function initCompany(S, opts = {}) {
  const start = opts.start_date || "2027-01-11";
  if (!isISODate(start)) throw new UserError(t("Start date must be yyyy-mm-dd"));
  S.tx(() => {
    const set = {
      company_name: opts.name || "My Company",
      company_code: opts.code || "",
      industry: opts.industry || "",
      student_id: opts.student_id || "",
      student_name: opts.student_name || "",
      seed: opts.seed || `${opts.industry || "blank"}|${opts.student_id || ""}`,
      start_date: start,
      virtual_date: start,
      currency: "MXN",
      tax_pct: "16",
      invoice_policy: "delivered",
      promise_days: "3",
      clv_years: "3",
      app_version: APP_VERSION,
      schema_version: String(SCHEMA_VERSION),
      created_real: new Date().toISOString(),
      weeks_simulated: "0",
      phase: "setup",
    };
    for (const [k, v] of Object.entries(set)) S.setSetting(k, v);
    if (!S.get("SELECT 1 FROM crm_stage")) for (const st of DEFAULT_STAGES) S.insert("crm_stage", st);
    if (!S.get("SELECT 1 FROM payment_term")) for (const pt of DEFAULT_TERMS) S.insert("payment_term", pt);
    if (!S.get("SELECT 1 FROM location")) S.insert("location", { code: "WH/Stock", name: "Main warehouse / Stock" });
    logEvent(S, {
      command: "createCompany", message: `Company "${set.company_name}" created (start date ${start})`,
      payload: { industry: set.industry, student_id: set.student_id }, tables: { write: ["settings", "crm_stage", "payment_term", "location"] },
    });
  });
}

export function companyInfo(S) {
  const keys = ["company_name", "company_code", "industry", "student_id", "student_name", "start_date", "virtual_date", "invoice_policy", "promise_days", "phase", "weeks_simulated", "seed"];
  const o = {};
  for (const k of keys) o[k] = S.setting(k, "");
  return o;
}

export function updateCompany(S, data) {
  S.tx(() => {
    for (const k of ["company_name", "student_id", "student_name", "invoice_policy", "promise_days", "clv_years"]) {
      if (data[k] !== undefined) S.setSetting(k, data[k]);
    }
    logEvent(S, { command: "updateSettings", message: "Company settings updated", payload: data, tables: { write: ["settings"] } });
  });
}

// ── partners ─────────────────────────────────────────────────────────────
export function validatePartner(S, p, id = null) {
  const errors = [];
  if (!p.code || !String(p.code).trim()) errors.push(t("Code is required"));
  if (!p.name || !String(p.name).trim()) errors.push(t("Name is required"));
  if (p.code) {
    const dup = S.get("SELECT id FROM partner WHERE code = ? AND id IS NOT ?", [String(p.code).trim(), id]);
    if (dup) errors.push(t("Code {code} is already used by another contact", { code: p.code }));
  }
  if (p.email && !isEmail(p.email)) errors.push(t("Email {email} is not valid", { email: p.email }));
  for (const k of ["kraljic_impact", "kraljic_risk"]) {
    if (p[k] !== null && p[k] !== undefined && p[k] !== "" && !(Number(p[k]) >= 1 && Number(p[k]) <= 5)) errors.push(t("Kraljic scores go from 1 to 5"));
  }
  if (p.lifecycle_stage && !LIFECYCLE.includes(p.lifecycle_stage)) errors.push(t("Unknown lifecycle stage {s}", { s: p.lifecycle_stage }));
  if (!p.is_customer && !p.is_vendor) errors.push(t("A contact must be a customer, a vendor or both"));
  return errors;
}

const PARTNER_FIELDS = ["code", "name", "email", "phone", "city", "rfc", "is_customer", "is_vendor", "segment", "lifecycle_stage",
  "demand_avg_week", "demand_cv", "payment_delay_days", "customer_term_id", "kraljic_impact", "kraljic_risk", "vendor_term_id",
  "reliability", "defect_rate", "active"];

export function savePartner(S, data, id = null) {
  const p = {};
  for (const k of PARTNER_FIELDS) if (data[k] !== undefined) p[k] = data[k] === "" ? null : data[k];
  if (p.code) p.code = String(p.code).trim();
  const merged = id ? { ...S.get("SELECT * FROM partner WHERE id = ?", [id]), ...p } : { is_customer: 0, is_vendor: 0, ...p };
  const errors = validatePartner(S, merged, id);
  if (errors.length) throw new UserError(errors[0], errors);
  const isNew = !id;
  return S.tx(() => {
    if (id) {
      S.update("partner", id, p);
    } else {
      if (merged.is_customer && !p.lifecycle_stage) p.lifecycle_stage = "prospect";
      id = S.insert("partner", { ...p, source: data.source || (currentActor() === "user" ? "manual" : currentActor()), created_at: S.today() });
    }
    logEvent(S, {
      command: isNew ? "createPartner" : "updatePartner",
      doc_type: "partner", doc_id: id, doc_number: merged.code,
      message: `${merged.is_vendor ? (merged.is_customer ? "Customer/vendor" : "Vendor") : "Customer"} ${merged.code} — ${merged.name} saved`,
      tables: { write: ["partner"] },
    });
    return id;
  });
}

// ── products ─────────────────────────────────────────────────────────────
const PRODUCT_FIELDS = ["code", "name", "category", "uom", "sale_price", "can_sell", "demand_weight", "cost", "can_purchase",
  "track_inventory", "cost_method", "view_sales", "view_purchase", "view_inventory", "active"];

export function validateProduct(S, p, id = null) {
  const errors = [];
  if (!p.code || !String(p.code).trim()) errors.push(t("Code is required"));
  if (!p.name || !String(p.name).trim()) errors.push(t("Name is required"));
  if (p.code) {
    const dup = S.get("SELECT id FROM product WHERE code = ? AND id IS NOT ?", [String(p.code).trim(), id]);
    if (dup) errors.push(t("Code {code} is already used by another product", { code: p.code }));
  }
  if (p.sale_price < 0 || p.cost < 0) errors.push(t("Prices cannot be negative"));
  return errors;
}
/** Warnings that do not block saving (shown in forms and the import test). */
export function productWarnings(p) {
  const w = [];
  if (p.cost > 0 && p.sale_price > 0 && p.sale_price < p.cost) w.push(t("Sale price is below cost"));
  return w;
}

/** data uses cents for sale_price and cost. `view` = which view is being saved (sales|purchase|inventory). */
export function saveProduct(S, data, id = null, view = null) {
  const p = {};
  for (const k of PRODUCT_FIELDS) if (data[k] !== undefined) p[k] = data[k] === "" ? null : data[k];
  if (p.code) p.code = String(p.code).trim();
  if (view) p[`view_${view}`] = 1;
  const merged = id ? { ...S.get("SELECT * FROM product WHERE id = ?", [id]), ...p } : { sale_price: 0, cost: 0, ...p };
  const errors = validateProduct(S, merged, id);
  if (errors.length) throw new UserError(errors[0], errors);
  const isNew = !id;
  return S.tx(() => {
    if (id) S.update("product", id, p);
    else {
      id = S.insert("product", { ...p, source: data.source || (currentActor() === "user" ? "manual" : currentActor()), created_at: S.today() });
      S.run("INSERT OR IGNORE INTO stock_quant(product_id, on_hand) VALUES (?, 0)", [id]);
    }
    logEvent(S, {
      command: isNew ? "createProduct" : "updateProduct", doc_type: "product", doc_id: id, doc_number: merged.code,
      message: `Product ${merged.code} — ${merged.name} saved${view ? ` (${view} view)` : ""}`,
      tables: { write: ["product", "stock_quant"] },
    });
    return id;
  });
}

// ── vendor prices ────────────────────────────────────────────────────────
export function saveVendorPrice(S, data, id = null) {
  const vp = {
    vendor_id: Number(data.vendor_id), product_id: Number(data.product_id),
    price: Number(data.price), min_qty: Number(data.min_qty ?? 1), lead_time_days: Number(data.lead_time_days ?? 7),
  };
  const vendor = S.get("SELECT * FROM partner WHERE id = ?", [vp.vendor_id]);
  if (!vendor || !vendor.is_vendor) throw new UserError(t("Choose a vendor"));
  const prod = S.get("SELECT * FROM product WHERE id = ?", [vp.product_id]);
  if (!prod) throw new UserError(t("Choose a product"));
  if (!(vp.price > 0)) throw new UserError(t("Vendor price must be greater than 0"));
  if (!(vp.min_qty >= 0)) throw new UserError(t("Minimum quantity cannot be negative"));
  if (!(vp.lead_time_days >= 0) || !Number.isInteger(vp.lead_time_days)) throw new UserError(t("Lead time must be a whole number of days ≥ 0"));
  return S.tx(() => {
    const dup = S.get("SELECT id FROM vendor_price WHERE vendor_id = ? AND product_id = ? AND min_qty = ? AND id IS NOT ?", [vp.vendor_id, vp.product_id, vp.min_qty, id]);
    if (dup) { S.update("vendor_price", dup.id, vp); id = dup.id; }
    else if (id) S.update("vendor_price", id, vp);
    else id = S.insert("vendor_price", vp);
    S.update("product", vp.product_id, { view_purchase: 1 });
    logEvent(S, {
      command: "saveVendorPrice", doc_type: "product", doc_id: vp.product_id, doc_number: prod.code,
      message: `Vendor price: ${vendor.name} sells ${prod.code} at ${(vp.price / 100).toFixed(2)} (min ${vp.min_qty}, ${vp.lead_time_days} days)`,
      tables: { write: ["vendor_price", "product"] },
    });
    return id;
  });
}
export function deleteVendorPrice(S, id) {
  S.tx(() => {
    const vp = S.get("SELECT * FROM vendor_price WHERE id = ?", [id]);
    if (!vp) return;
    S.run("DELETE FROM vendor_price WHERE id = ?", [id]);
    logEvent(S, { command: "deleteVendorPrice", doc_type: "product", doc_id: vp.product_id, message: `Vendor price #${id} removed`, tables: { write: ["vendor_price"] } });
  });
}

// ── reorder rules ────────────────────────────────────────────────────────
export function saveReorderRule(S, data) {
  const productId = Number(data.product_id);
  const min = Number(data.min_qty), max = Number(data.max_qty);
  const prod = S.get("SELECT * FROM product WHERE id = ?", [productId]);
  if (!prod) throw new UserError(t("Choose a product"));
  if (!(min >= 0) || !(max >= 0)) throw new UserError(t("Min and max must be numbers ≥ 0"));
  if (max < min) throw new UserError(t("Max ({max}) must be greater than or equal to min ({min})", { min, max }));
  return S.tx(() => {
    const existing = S.get("SELECT id FROM reorder_rule WHERE product_id = ?", [productId]);
    const row = { product_id: productId, min_qty: min, max_qty: max, auto: data.auto ? 1 : 0 };
    const id = existing ? (S.update("reorder_rule", existing.id, row), existing.id) : S.insert("reorder_rule", row);
    S.update("product", productId, { view_inventory: 1 });
    logEvent(S, {
      command: "saveReorderRule", doc_type: "product", doc_id: productId, doc_number: prod.code,
      message: `Reorder rule ${prod.code}: min ${min}, max ${max}${row.auto ? " (automatic)" : ""}`,
      tables: { write: ["reorder_rule"] },
    });
    return id;
  });
}
export function deleteReorderRule(S, id) {
  S.tx(() => {
    const r = S.get("SELECT * FROM reorder_rule WHERE id = ?", [id]);
    if (!r) return;
    S.run("DELETE FROM reorder_rule WHERE id = ?", [id]);
    logEvent(S, { command: "deleteReorderRule", doc_type: "product", doc_id: r.product_id, message: `Reorder rule removed`, tables: { write: ["reorder_rule"] } });
  });
}

// ── physical inventory (counted → Apply) ─────────────────────────────────
export function setCounted(S, productId, qty) {
  const q = qty === null || qty === "" ? null : Number(qty);
  if (q !== null && !(q >= 0)) throw new UserError(t("Counted quantity must be ≥ 0"));
  S.tx(() => {
    S.run("INSERT INTO stock_quant(product_id, on_hand, counted) VALUES (?, 0, ?) ON CONFLICT(product_id) DO UPDATE SET counted = excluded.counted", [productId, q]);
  });
}
/** Post all counted quantities as the new on-hand (Odoo: "Apply All"). */
export function applyInventory(S) {
  return S.tx(() => {
    const rows = S.all("SELECT q.*, p.code, p.cost FROM stock_quant q JOIN product p ON p.id = q.product_id WHERE q.counted IS NOT NULL");
    for (const r of rows) {
      const diff = r.counted - r.on_hand;
      S.run("UPDATE stock_quant SET on_hand = counted, counted = NULL WHERE product_id = ?", [r.product_id]);
      S.update("product", r.product_id, { view_inventory: 1 });
      logEvent(S, {
        command: "applyInventory", doc_type: "product", doc_id: r.product_id, doc_number: r.code,
        message: `Inventory adjustment ${r.code}: ${r.on_hand} → ${r.counted} (${diff >= 0 ? "+" : ""}${diff})`,
        payload: { before: r.on_hand, after: r.counted, value_change: Math.round(diff * r.cost) },
        tables: { read: ["stock_quant"], write: ["stock_quant", "event_log"] },
      });
    }
    return rows.length;
  });
}

export const moneyIn = toCents;
