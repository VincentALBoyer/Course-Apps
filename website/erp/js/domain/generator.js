/* Company generator: industry + student ID → a unique, deterministic
 * company (same inputs → same company, so a lost file can be rebuilt and
 * the instructor can regenerate any student's data). The dataset is given
 * to the student as a raw-data workbook (the company's old spreadsheets)
 * with a few planted data errors that the import test / data-quality check
 * finds. */
import { rngFrom, addDays, clamp, norm } from "../core/util.js?v=dev";
import { PACKS, DEMO_FURNITURE } from "./packs.js?v=dev";
import { initCompany, savePartner, saveProduct, saveVendorPrice, saveReorderRule, setCounted, applyInventory } from "./master.js?v=dev";
import { createOpportunity } from "./crm.js?v=dev";
import { withActor, logEvent } from "./core.js?v=dev";
import { ENTITIES } from "./importer.js?v=dev";

export const DEFAULT_START = "2027-01-11";

const slug = (s) => norm(s).replace(/\b(sa|de|cv|y|del|la|el|los|las)\b/g, "").replace(/\s+/g, "").slice(0, 14) || "empresa";
const niceStep = (x) => (x >= 5000 ? 50 : x >= 1000 ? 10 : x >= 100 ? 5 : 1);
const nicePrice = (x) => Math.max(1, Math.round(x / niceStep(x)) * niceStep(x));

function fakeRFC(rng, name) {
  const letters = norm(name).replace(/[^a-z]/g, "").toUpperCase().padEnd(3, "X").slice(0, 3);
  const yy = String(rng.int(70, 99)).padStart(2, "0"), mm = String(rng.int(1, 12)).padStart(2, "0"), dd = String(rng.int(1, 28)).padStart(2, "0");
  const al = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
  return `${letters}${yy}${mm}${dd}${al[rng.int(0, al.length - 1)]}${al[rng.int(0, al.length - 1)]}${rng.int(0, 9)}`;
}
const phone = (rng, area = "81") => `+52 ${area} ${rng.int(1000, 9999)} ${rng.int(1000, 9999)}`;

/** Weekly demand per product (units), from customers' profiles and product weights. */
function weeklyDemand(ds) {
  const total = ds.customers.filter((c) => c.lifecycle_stage !== "lost").reduce((s, c) => s + (c.demand_avg_week || 0), 0);
  const wsum = ds.products.reduce((s, p) => s + p.demand_weight, 0) || 1;
  return Object.fromEntries(ds.products.map((p) => [p.code, (total * p.demand_weight) / wsum]));
}

/** Generate a company dataset (money in cents). */
export function generateCompany(industry, studentId, { startDate = DEFAULT_START, studentName = "", companyName = "" } = {}) {
  const sid = String(studentId || "").trim();
  if (industry === "furniture" && sid.toUpperCase() === "DEMO") {
    const demo = demoDataset({ startDate });
    if (String(companyName || "").trim()) demo.company.name = String(companyName).trim();
    return demo;
  }
  const pack = PACKS[industry];
  if (!pack) throw new Error(`Unknown industry ${industry}`);
  const rng = rngFrom(`${industry}|${sid.toUpperCase()}`);
  const base = rng.pick(pack.companies);
  const company = { name: String(companyName || "").trim() || `${base} SA de CV`, industry, student_id: sid.toUpperCase(), student_name: studentName, start_date: startDate, seed: `${industry}|${sid.toUpperCase()}` };

  // products: 10 of the pack's 12, prices ±15 %
  const prodDefs = rng.sample(pack.products, 10).sort((a, b) => a[0].localeCompare(b[0]));
  const products = prodDefs.map(([code, name, category, uom, price, ratio, weight]) => {
    const sale = nicePrice(price * rng.uniform(0.87, 1.15));
    return { code, name, category, uom, sale_price: sale * 100, demand_weight: Math.round(weight * rng.uniform(0.7, 1.3) * 10) / 10, cost: 0, track_inventory: 1, _ratio: ratio * rng.uniform(0.92, 1.06) };
  });
  // suppliers: 5 of 6, covering every category used
  const cats = [...new Set(products.map((p) => p.category))];
  let supDefs = rng.sample(pack.suppliers, 5);
  for (const c of cats) {
    if (!supDefs.some((s) => s[8].includes(c))) {
      const extra = pack.suppliers.find((s) => s[8].includes(c) && !supDefs.includes(s));
      if (extra) supDefs = [...supDefs.slice(0, -1), extra];
    }
  }
  const suppliers = supDefs.map((s, i) => {
    const [name, city, lmin, lmax, rel, def, imp, risk, scats] = s;
    return {
      code: `V${String(i + 1).padStart(3, "0")}`, name, city, cats: scats, lmin, lmax,
      email: `ventas@${slug(name)}.example.com`, phone: phone(rng, city === "Monterrey" ? "81" : String(rng.int(222, 999))), rfc: fakeRFC(rng, name),
      kraljic_impact: clamp(imp + rng.int(-1, 1), 1, 5), kraljic_risk: clamp(risk + rng.int(-1, 1), 1, 5),
      payment_term: rng.pick(["30D", "30D", "45D", "60D", "15D"]),
      reliability: Math.round(clamp(rel + rng.uniform(-0.06, 0.05), 0.55, 0.99) * 100) / 100,
      defect_rate: Math.round(clamp(def + rng.uniform(-0.01, 0.02), 0, 0.12) * 1000) / 1000,
    };
  });
  // vendor prices: a main vendor per product (its price = standard cost); 3 products get a 2nd offer
  const vendor_prices = [];
  for (const p of products) {
    const cands = suppliers.filter((s) => s.cats.includes(p.category));
    const main = cands.length ? rng.pick(cands) : rng.pick(suppliers);
    const price = nicePrice((p.sale_price / 100) * p._ratio);
    p.cost = price * 100;
    vendor_prices.push({ supplier_code: main.code, product_code: p.code, price: price * 100, min_qty: 1, lead_time_days: rng.int(main.lmin, main.lmax) });
  }
  const multi = rng.sample(products, 3);
  for (const p of multi) {
    const mainCode = vendor_prices.find((v) => v.product_code === p.code).supplier_code;
    const others = suppliers.filter((s) => s.code !== mainCode && s.cats.includes(p.category));
    const alt = others.length ? rng.pick(others) : suppliers.find((s) => s.code !== mainCode);
    const mainLead = vendor_prices.find((v) => v.product_code === p.code).lead_time_days;
    const cheaper = rng.chance(0.6);
    vendor_prices.push(cheaper
      ? { supplier_code: alt.code, product_code: p.code, price: nicePrice((p.cost / 100) * rng.uniform(0.9, 0.96)) * 100, min_qty: rng.pick([10, 12, 20, 24]), lead_time_days: mainLead + rng.int(3, 10) }
      : { supplier_code: alt.code, product_code: p.code, price: nicePrice((p.cost / 100) * rng.uniform(1.04, 1.1)) * 100, min_qty: 1, lead_time_days: Math.max(1, Math.round(mainLead / 2)) });
  }
  products.forEach((p) => delete p._ratio);
  suppliers.forEach((s) => { delete s.cats; delete s.lmin; delete s.lmax; });

  // customers: 8 across segments
  const customers = [];
  const segs = pack.segments;
  const usedNames = new Set();
  for (let i = 0; i < 8; i++) {
    const open = segs.filter((sg) => sg.names.some((n) => !usedNames.has(n)));
    const seg = i < segs.length ? segs[i] : rng.pick(open.length ? open : segs);
    const free = seg.names.filter((n) => !usedNames.has(n));
    const name = free.length ? rng.pick(free) : `${rng.pick(seg.names)} ${i + 1}`;
    usedNames.add(name);
    const avgW = Math.round(rng.uniform(seg.avg[0], seg.avg[1]) * (industry === "furniture" ? 0.5 : 0.35));
    customers.push({
      code: `C${String(i + 1).padStart(3, "0")}`, name, email: `compras@${slug(name)}.example.com`, phone: phone(rng), city: rng.pick(pack.cities),
      rfc: fakeRFC(rng, name), segment: seg.segment, lifecycle_stage: i < 6 ? "active" : "prospect",
      demand_avg_week: Math.max(1, avgW), demand_cv: Math.round(rng.uniform(seg.cv[0], seg.cv[1]) * 100) / 100,
      payment_delay_days: rng.int(seg.delay[0], seg.delay[1]), payment_term: seg.term,
    });
  }
  // opportunities: one per customer
  const stagesPick = ["New", "New", "Qualified", "Qualified", "Proposition", "Proposition", "New", "Qualified"];
  const opportunities = customers.map((c, i) => {
    const p = rng.pick(products);
    const qty = rng.int(4, 20);
    return { name: `${rng.pick(pack.deals)} — ${c.name.split(" ").slice(0, 2).join(" ")}`, customer_code: c.code, expected_revenue: nicePrice((p.sale_price / 100) * qty) * 100, stage: stagesPick[i], expected_close: addDays(startDate, rng.int(10, 60)) };
  });
  const ds = { company, customers, products, suppliers, vendor_prices, opportunities, stock: [], reorder_rules: [] };
  // stock and (s, S) rules from weekly demand and lead time
  const wk = weeklyDemand(ds);
  const lead = (code) => Math.min(...vendor_prices.filter((v) => v.product_code === code).map((v) => v.lead_time_days));
  const ruled = rng.sample(products, 6);
  ds.reorder_rules = ruled.map((p) => {
    const d = Math.max(0.5, wk[p.code]);
    const min = Math.max(1, Math.ceil((d * lead(p.code)) / 7));
    return { product_code: p.code, min_qty: min, max_qty: min + Math.max(2, Math.ceil(d * 2)) };
  });
  const low = new Set(rng.sample(ruled, 2).map((p) => p.code));
  ds.stock = products.map((p, i) => {
    const d = Math.max(0.5, wk[p.code]);
    const qty = low.has(p.code) ? (i % 2 ? 0 : 1) : Math.round(d * rng.uniform(1.5, 4));
    return { product_code: p.code, qty };
  });
  return ds;
}

/** Muebles Norte SA — the furniture demo company of the course (Odoo test data). */
export function demoDataset({ startDate = DEFAULT_START } = {}) {
  const D = DEMO_FURNITURE;
  const segTerm = { Corporate: "30D", "Education & health": "45D", Hospitality: "30D", "Startups & coworking": "15D" };
  const demand = { C001: [6, 0.4, 35], C002: [5, 0.5, 40], C003: [3, 0.6, 12], C004: [4, 0.5, 55], C005: [3, 0.6, 50], C006: [2, 0.5, 30], C007: [3, 0.5, 30], C008: [2, 0.7, 10] };
  const rng = rngFrom("furniture|DEMO");
  return {
    company: { name: "Muebles Norte SA", industry: "furniture", student_id: "DEMO", student_name: "", start_date: startDate, seed: "furniture|DEMO" },
    customers: D.customers.map(([code, name, email, ph, city, segment], i) => ({
      code, name, email, phone: ph, city, rfc: fakeRFC(rng, name), segment, lifecycle_stage: i < 6 ? "active" : "prospect",
      demand_avg_week: demand[code][0], demand_cv: demand[code][1], payment_delay_days: demand[code][2], payment_term: segTerm[segment],
    })),
    products: D.products.map(([code, name, category, sale, cost, weight]) => ({ code, name, category, uom: "Units", sale_price: sale * 100, cost: cost * 100, demand_weight: weight, track_inventory: 1 })),
    suppliers: D.vendors.map(([code, name, email, ph, city, imp, risk, rel, def]) => ({ code, name, email, phone: ph, city, rfc: fakeRFC(rng, name), kraljic_impact: imp, kraljic_risk: risk, payment_term: "30D", reliability: rel, defect_rate: def })),
    vendor_prices: D.vendor_prices.map(([s, p, price, min, lead]) => ({ supplier_code: s, product_code: p, price: price * 100, min_qty: min, lead_time_days: lead })),
    opportunities: D.opportunities.map(([name, c, rev, stage], i) => ({ name, customer_code: c, expected_revenue: rev * 100, stage, expected_close: addDays(startDate, 14 + 7 * i) })),
    stock: Object.entries(D.stock).map(([product_code, qty]) => ({ product_code, qty })),
    reorder_rules: D.rules.map(([product_code, min_qty, max_qty]) => ({ product_code, min_qty, max_qty })),
  };
}

// ── raw data (the company's old spreadsheets) ────────────────────────────
const pesos = (c) => Math.round(c) / 100;
const ddmmyyyy = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const LIFE_ES = { prospect: "Prospecto", active: "Activo", at_risk: "En riesgo", lost: "Perdido" };
const STAGE_ES = { New: "Nuevo", Qualified: "Calificado", Proposition: "Propuesta", Won: "Ganado" };
const TERMS = [["IMM", "Contado", 0], ["15D", "15 días", 15], ["30D", "30 días", 30], ["45D", "45 días", 45], ["60D", "60 días", 60], ["90D", "90 días", 90]];
const TERM_ES = Object.fromEntries(TERMS.map(([c, n]) => [c, n]));
const TERM_DAYS = Object.fromEntries(TERMS.map(([c, , d]) => [c, d]));
export const RAW_SHEETS = ["Léeme", "Clientes", "Catálogo", "Oportunidades", "Proveedores", "Lista de precios", "Conteo físico", "Mín y máx", "Condiciones de pago"];

/**
 * One workbook with the company's legacy spreadsheets, as they were kept
 * before the ERP: Spanish column names that do not match the import
 * templates, values in other formats (statuses and stages in Spanish,
 * "30 días" instead of a payment-term code, lead times as text, customers
 * and suppliers by name, one catalog for the three product views) and, with
 * `plant`, a few realistic data errors. The student moves it into the
 * templates of each section and imports it: the Excel → ERP transition.
 */
export function rawDataWorkbook(ds, { plant = true } = {}) {
  const c = ds.company;
  const custName = Object.fromEntries(ds.customers.map((x) => [x.code, x.name]));
  const supName = Object.fromEntries(ds.suppliers.map((x) => [x.code, x.name]));
  const prodName = Object.fromEntries(ds.products.map((p) => [p.code, p.name]));
  const clientes = ds.customers.map((x) => [x.code, x.name, x.email, x.phone, x.city, x.rfc, x.segment, LIFE_ES[x.lifecycle_stage] || x.lifecycle_stage, x.demand_avg_week, x.demand_cv, x.payment_delay_days, TERM_ES[x.payment_term] || x.payment_term]);
  const catalogo = ds.products.map((p) => [p.code, p.name, p.category, p.uom, pesos(p.sale_price), pesos(p.cost), p.demand_weight, "Sí", "Sí", p.track_inventory ? "Sí" : "No"]);
  const sellers = ["Laura Garza", "Jorge Treviño", "Sofía Medina"];
  const opps = ds.opportunities.map((o, i) => [sellers[i % sellers.length], custName[o.customer_code] || o.customer_code, o.name, pesos(o.expected_revenue), STAGE_ES[o.stage] || o.stage, ddmmyyyy(o.expected_close)]);
  const proveedores = ds.suppliers.map((s) => [s.code, s.name, s.email, s.phone, s.city, s.rfc, s.kraljic_impact, s.kraljic_risk, TERM_DAYS[s.payment_term] ?? 30, Math.round(s.reliability * 100), Math.round(s.defect_rate * 1000) / 10]);
  let precios = ds.vendor_prices.map((v) => [supName[v.supplier_code] || v.supplier_code, v.product_code, prodName[v.product_code] || "", pesos(v.price), v.min_qty, `${v.lead_time_days} días`]);
  const conteo = ds.stock.map((x) => [x.product_code, prodName[x.product_code] || "", "WH/Stock", x.qty]);
  const minmax = ds.reorder_rules.map((r) => [r.product_code, prodName[r.product_code] || "", r.min_qty, r.max_qty]);

  if (plant) {
    const rng = rngFrom(`${c.seed}|plant`);
    // Customers: a duplicate (same company under a new number) and a mistyped email.
    const d = ds.customers[2];
    clientes.push([`C${String(ds.customers.length + 1).padStart(3, "0")}`, d.name, d.email.replace("compras@", "ventas@"), d.phone, d.city, "", d.segment, "Prospecto", d.demand_avg_week, d.demand_cv, d.payment_delay_days, TERM_ES[d.payment_term] || d.payment_term]);
    clientes[4][2] = clientes[4][2].replace("@", "@@");
    // Price list: a product code that does not exist; a product left without any supplier.
    const p0 = ds.products[rng.int(0, ds.products.length - 1)];
    precios.splice(3, 0, [precios[0][0], p0.code.slice(0, -1) + "X", p0.name, precios[0][3], 1, precios[0][5]]);
    const orphan = ds.products.find((p) => ds.vendor_prices.filter((v) => v.product_code === p.code).length === 1 && p.code !== p0.code);
    if (orphan) precios = precios.filter((r) => r[1] !== orphan.code);
    // Catalog: a cost above the sale price (negative margin).
    const pricey = catalogo.find((r) => r[0] !== orphan?.code);
    pricey[5] = Math.round(pricey[4] * 1.08);
    // Count sheet: a location written the old way; min/max: one rule typed the wrong way round.
    for (const i of [1, 4, 7]) if (conteo[i]) conteo[i][2] = "Almacén";
    if (minmax[2]) { const r = minmax[2]; [r[2], r[3]] = [r[3], r[2]]; }
  }
  const leeme = [
    [`${c.name} — datos heredados / legacy data`],
    [`Industria / industry: ${c.industry}   Matrícula / student ID: ${c.student_id || "—"}`],
    [""],
    ["ES — Estas son las hojas de cálculo que la empresa usaba antes del ERP (ventas, compras y almacén). Tu trabajo: cargarlas en EduERP."],
    ["   1. En cada sección de EduERP (Contactos, Productos, CRM, Compras, Inventario) usa ⬆ Importar y descarga la plantilla de esa sección. Lee su hoja Guía."],
    ["   2. Copia los datos de este libro a la plantilla: los nombres de columna y los formatos no son los mismos (estatus, etapas, condiciones de pago, tiempos de entrega…)."],
    ["   3. Sube la plantilla, revisa el mapeo, presiona Probar, corrige y luego Importar. Orden: clientes → productos → oportunidades → proveedores → costos → precios → inventario → conteo → mín/máx."],
    ["   Los datos tienen algunos errores reales (duplicados, correos mal escritos, claves que no existen…). La prueba de importación y la calificación de calidad de datos te ayudan a encontrarlos."],
    [""],
    ["EN — These are the spreadsheets the company used before the ERP (sales, purchasing, warehouse). Your job: load them into EduERP."],
    ["   1. In each section of EduERP (Contacts, Products, CRM, Purchase, Inventory) use ⬆ Import and download that section's template. Read its Guideline sheet."],
    ["   2. Copy the data from this workbook into the template: column names and formats are not the same (statuses, stages, payment terms, lead times…)."],
    ["   3. Upload the template, check the mapping, press Test, fix, then Import. Order: customers → products → opportunities → suppliers → costs → prices → inventory → count → min/max."],
    ["   The data contains a few real-life errors (duplicates, mistyped emails, codes that do not exist…). The import test and the data-quality score help you find them."],
    [""],
    ["Importes en pesos mexicanos (MXN) sin IVA. / Amounts in Mexican pesos (MXN) without VAT (IVA)."],
  ];
  return {
    "Léeme": leeme,
    "Clientes": [["No. cliente", "Razón social", "Correo electrónico", "Teléfono", "Ciudad", "RFC", "Segmento", "Estatus", "Piezas por semana (prom.)", "Variabilidad (CV)", "Días promedio de pago", "Condición de pago"], ...clientes],
    "Catálogo": [["Clave", "Descripción", "Línea", "Unidad", "Precio de lista", "Costo estándar", "Popularidad", "Se vende", "Se compra", "Inventariable"], ...catalogo],
    "Oportunidades": [["Vendedor", "Cliente", "Oportunidad", "Monto estimado", "Etapa", "Cierre estimado"], ...opps],
    "Proveedores": [["Clave", "Proveedor", "Correo", "Teléfono", "Ciudad", "RFC", "Impacto en utilidad (1-5)", "Riesgo de suministro (1-5)", "Crédito (días)", "% entregas a tiempo", "% piezas rechazadas"], ...proveedores],
    "Lista de precios": [["Proveedor", "Clave producto", "Descripción", "Precio unitario", "Pedido mínimo", "Tiempo de entrega"], ...precios],
    "Conteo físico": [["Clave", "Descripción", "Ubicación", "Cantidad contada"], ...conteo],
    "Mín y máx": [["Clave", "Descripción", "Mínimo", "Máximo"], ...minmax],
    "Condiciones de pago": [["Código", "Descripción", "Días"], ...TERMS],
  };
}

/**
 * The same data, clean and already in the import templates' format:
 * { entityId: array-of-arrays (template header + rows) }. Used for the demo
 * samples and as the instructor's reference.
 */
export function templateData(ds) {
  const rows = {
    customers: ds.customers.map((x) => ({ code: x.code, name: x.name, email: x.email, phone: x.phone, city: x.city, rfc: x.rfc, segment: x.segment, lifecycle_stage: x.lifecycle_stage, demand_avg_week: x.demand_avg_week, demand_cv: x.demand_cv, payment_delay_days: x.payment_delay_days, customer_term_id: x.payment_term })),
    products_sales: ds.products.map((p) => ({ code: p.code, name: p.name, category: p.category, uom: p.uom, sale_price: pesos(p.sale_price), can_sell: 1, demand_weight: p.demand_weight })),
    opportunities: ds.opportunities.map((o) => ({ name: o.name, partner_id: o.customer_code, expected_revenue: pesos(o.expected_revenue), stage_id: o.stage, expected_close: o.expected_close })),
    suppliers: ds.suppliers.map((s) => ({ code: s.code, name: s.name, email: s.email, phone: s.phone, city: s.city, rfc: s.rfc, kraljic_impact: s.kraljic_impact, kraljic_risk: s.kraljic_risk, vendor_term_id: s.payment_term, reliability: Math.round(s.reliability * 100), defect_rate: Math.round(s.defect_rate * 1000) / 10 })),
    products_purchase: ds.products.map((p) => ({ id: p.code, cost: pesos(p.cost), can_purchase: 1 })),
    vendor_prices: ds.vendor_prices.map((v) => ({ vendor_id: v.supplier_code, product_id: v.product_code, price: pesos(v.price), min_qty: v.min_qty, lead_time_days: v.lead_time_days })),
    products_inventory: ds.products.map((p) => ({ id: p.code, track_inventory: p.track_inventory ? 1 : 0, cost_method: "standard" })),
    stock: ds.stock.map((x) => ({ product_id: x.product_code, location_id: "WH/Stock", counted: x.qty })),
    reorder_rules: ds.reorder_rules.map((r) => ({ product_id: r.product_code, min_qty: r.min_qty, max_qty: r.max_qty, auto: 0 })),
    payment_terms: [{ code: "90D", name: "90 days", days: 90 }],
  };
  const out = {};
  for (const [id, list] of Object.entries(rows)) {
    const fields = ENTITIES[id].fields;
    out[id] = [fields.map((f) => f.col), ...list.map((r) => fields.map((f) => r[f.key] ?? ""))];
  }
  return out;
}

// ── load a dataset directly (demo company, catch-up files) ──────────────
/**
 * parts: any of "crm", "srm", "erp". The company must be initialised first
 * (initCompany) unless `init` is true.
 */
/** Set-up stages a company can be rebuilt at (instructor tools): 0 = empty
 * (the student imports the raw data), 1 = CRM done, 2 = CRM + SRM done,
 * 3 = set-up complete. Same industry + student ID → same data. */
export const STAGE_PARTS = [[], ["crm"], ["crm", "srm"], ["crm", "srm", "erp"]];
export function companyAtStage(S, { industry, studentId, studentName = "", companyName = "", stage = 0 }) {
  const ds = generateCompany(industry, studentId, { studentName, companyName });
  const parts = STAGE_PARTS[stage] || [];
  if (!parts.length) initCompany(S, { name: ds.company.name, industry: ds.company.industry, student_id: ds.company.student_id, student_name: studentName, start_date: ds.company.start_date, seed: ds.company.seed });
  else loadDataset(S, { ...ds, company: { ...ds.company, student_name: studentName } }, { parts });
  return S;
}

export function loadDataset(S, ds, { parts = ["crm", "srm", "erp"], init = true, applyStock = true } = {}) {
  return S.batch(() => S.tx(() => withActor(S, "generator", () => {
    if (init) initCompany(S, { name: ds.company.name, industry: ds.company.industry, student_id: ds.company.student_id, student_name: ds.company.student_name, start_date: ds.company.start_date, seed: ds.company.seed });
    const term = (code) => S.val("SELECT id FROM payment_term WHERE code = ?", [code]);
    const pid = (code) => S.val("SELECT id FROM product WHERE code = ?", [code]);
    const partner = (code) => S.val("SELECT id FROM partner WHERE code = ?", [code]);
    if (parts.includes("crm")) {
      for (const c of ds.customers) {
        savePartner(S, { code: c.code, name: c.name, email: c.email, phone: c.phone, city: c.city, rfc: c.rfc, is_customer: 1, segment: c.segment, lifecycle_stage: c.lifecycle_stage, demand_avg_week: c.demand_avg_week, demand_cv: c.demand_cv, payment_delay_days: c.payment_delay_days, customer_term_id: term(c.payment_term), source: "generator" });
      }
      for (const p of ds.products) saveProduct(S, { code: p.code, name: p.name, category: p.category, uom: p.uom, sale_price: p.sale_price, demand_weight: p.demand_weight, can_sell: 1, source: "generator" }, null, "sales");
      const stageId = (name) => S.val("SELECT id FROM crm_stage WHERE name = ?", [name]);
      for (const o of ds.opportunities) createOpportunity(S, { name: o.name, partner_id: partner(o.customer_code), expected_revenue: o.expected_revenue, stage_id: stageId(o.stage), expected_close: o.expected_close, source: "generator" });
    }
    if (parts.includes("srm")) {
      for (const s of ds.suppliers) {
        const ex = partner(s.code);
        const data = { code: s.code, name: s.name, email: s.email, phone: s.phone, city: s.city, rfc: s.rfc, is_vendor: 1, kraljic_impact: s.kraljic_impact, kraljic_risk: s.kraljic_risk, vendor_term_id: term(s.payment_term), reliability: s.reliability, defect_rate: s.defect_rate, source: "generator" };
        if (ex) savePartner(S, data, ex); else savePartner(S, data);
      }
      for (const p of ds.products) saveProduct(S, { cost: p.cost, can_purchase: 1 }, pid(p.code), "purchase");
      for (const v of ds.vendor_prices) saveVendorPrice(S, { vendor_id: partner(v.supplier_code), product_id: pid(v.product_code), price: v.price, min_qty: v.min_qty, lead_time_days: v.lead_time_days });
    }
    if (parts.includes("erp")) {
      for (const p of ds.products) saveProduct(S, { track_inventory: p.track_inventory ?? 1, cost_method: "standard" }, pid(p.code), "inventory");
      for (const s of ds.stock) setCounted(S, pid(s.product_code), s.qty);
      if (applyStock) applyInventory(S);
      for (const r of ds.reorder_rules) saveReorderRule(S, { product_id: pid(r.product_code), min_qty: r.min_qty, max_qty: r.max_qty, auto: 0 });
    }
    logEvent(S, { command: "loadDataset", message: `Master data loaded (${parts.join(", ")}) for ${ds.company.name}`, tables: { write: ["partner", "product", "vendor_price", "opportunity", "stock_quant", "reorder_rule"] } });
  })));
}
