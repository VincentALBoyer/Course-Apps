/* Company generator: industry + student ID → a unique, deterministic
 * company (same inputs → same company, so a lost file can be rebuilt and
 * the instructor can regenerate any student's data). The dataset is split
 * into the three session workbooks (CRM, SRM, ERP), optionally with a few
 * planted data errors that the import test / data-quality check finds. */
import { rngFrom, addDays, clamp, norm } from "../core/util.js?v=dev";
import { PACKS, DEMO_FURNITURE } from "./packs.js?v=dev";
import { initCompany, savePartner, saveProduct, saveVendorPrice, saveReorderRule, setCounted, applyInventory } from "./master.js?v=dev";
import { createOpportunity } from "./crm.js?v=dev";
import { withActor, logEvent } from "./core.js?v=dev";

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
export function generateCompany(industry, studentId, { startDate = DEFAULT_START, studentName = "" } = {}) {
  const sid = String(studentId || "").trim();
  if (industry === "furniture" && sid.toUpperCase() === "DEMO") return demoDataset({ startDate });
  const pack = PACKS[industry];
  if (!pack) throw new Error(`Unknown industry ${industry}`);
  const rng = rngFrom(`${industry}|${sid.toUpperCase()}`);
  const base = rng.pick(pack.companies);
  const company = { name: `${base} SA de CV`, industry, student_id: sid.toUpperCase(), student_name: studentName, start_date: startDate, seed: `${industry}|${sid.toUpperCase()}` };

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

// ── workbooks ────────────────────────────────────────────────────────────
const pesos = (c) => Math.round(c) / 100;

export const WORKBOOK_INFO = {
  crm: { file: "crm_setup.xlsx", session: 1, title: "Session 1 — CRM set-up", order: ["Company", "Customers", "Products", "Opportunities"] },
  srm: { file: "srm_setup.xlsx", session: 2, title: "Session 2 — SRM set-up", order: ["Suppliers", "ProductsPurchasing", "VendorPrices"] },
  erp: { file: "erp_setup.xlsx", session: 3, title: "Session 3 — ERP set-up", order: ["ProductsInventory", "Stock", "ReorderRules", "PaymentTerms"] },
};

function readme(part, ds, plant) {
  const info = WORKBOOK_INFO[part];
  const lines = [
    [`EduERP — ${info.title}`],
    [`Company: ${ds.company.name}   Industry: ${ds.company.industry}   Student ID: ${ds.company.student_id || "(template)"}`],
    [""],
    ["How to use this workbook"],
    ["1. Open EduERP, then Import (top menu). Upload this file."],
    ["2. Import the sheets in this order (references must exist first):"],
    ...info.order.map((s, i) => [`     ${i + 1}. ${s}`]),
    ["3. For each sheet: check the column mapping, press Test, read the messages, fix, then Import."],
    ["4. Codes are references: a vendor price refers to a supplier code and a product code that must already be imported."],
    ["5. Money is in Mexican pesos (MXN) without IVA. Quantities are in the product's unit of measure."],
    [""],
  ];
  if (part === "crm") lines.push(["Required personal edits (Session 1): create 1 customer and 2 products by hand in the app before or after importing."]);
  if (part === "srm") lines.push(["Required personal edits (Session 2): add 1 alternative supplier price by hand and justify one supplier choice in the decision log."]);
  if (part === "erp") lines.push(["Required personal edits (Session 3): after importing the counts, press Apply in Inventory → Physical inventory; set or change at least one reorder rule by hand."]);
  if (plant) {
    lines.push([""], ["⚠ This workbook contains a few realistic data problems (like the ones met when loading data into a real ERP)."],
      ["   The import test and the data-quality score will help you find them. Fix them in the file or in the app, and note what you did."]);
  }
  lines.push([""], ["Columns"]);
  return lines;
}

/** Build the three workbooks as { part: { sheetName: array-of-arrays } }. plant = add planted errors. */
export function buildWorkbooks(ds, { plant = true } = {}) {
  const c = ds.company;
  const cust = ds.customers.map((x) => [x.code, x.name, x.email, x.phone, x.city, x.rfc, x.segment, x.lifecycle_stage, x.demand_avg_week, x.demand_cv, x.payment_delay_days, x.payment_term]);
  const custHead = ["code", "name", "email", "phone", "city", "rfc", "segment", "lifecycle_stage", "avg_qty_week", "variability_cv", "payment_delay_days", "payment_term"];
  const prodSales = ds.products.map((p) => [p.code, p.name, p.category, p.uom, pesos(p.sale_price), 1, p.demand_weight]);
  const opps = ds.opportunities.map((o) => [o.name, o.customer_code, pesos(o.expected_revenue), o.stage, o.expected_close]);
  const sup = ds.suppliers.map((s) => [s.code, s.name, s.email, s.phone, s.city, s.rfc, s.kraljic_impact, s.kraljic_risk, s.payment_term, Math.round(s.reliability * 100), Math.round(s.defect_rate * 1000) / 10]);
  const prodPur = ds.products.map((p) => [p.code, pesos(p.cost), 1]);
  let vps = ds.vendor_prices.map((v) => [v.supplier_code, v.product_code, pesos(v.price), v.min_qty, v.lead_time_days]);
  const prodInv = ds.products.map((p) => [p.code, p.track_inventory ? 1 : 0, "standard"]);
  const stock = ds.stock.map((s) => [s.product_code, "WH/Stock", s.qty]);
  const rules = ds.reorder_rules.map((r) => [r.product_code, r.min_qty, r.max_qty, 0]);
  const terms = [["IMM", "Immediate payment", 0], ["15D", "15 days", 15], ["30D", "30 days", 30], ["45D", "45 days", 45], ["60D", "60 days", 60], ["90D", "90 days", 90]];

  let custHeadOut = custHead;
  if (plant) {
    const rng = rngFrom(`${c.seed}|plant`);
    // CRM: a column that auto-maps to the wrong field; a duplicate customer; a bad email; an unknown stage.
    custHeadOut = [...custHead, "company"];
    cust.forEach((r) => r.push(c.name));
    const d = ds.customers[2];
    cust.push([`C${String(ds.customers.length + 1).padStart(3, "0")}`, d.name, d.email.replace("compras@", "ventas@"), d.phone, d.city, "", d.segment, "prospect", d.demand_avg_week, d.demand_cv, d.payment_delay_days, d.payment_term, c.name]);
    cust[4][2] = cust[4][2].replace("@", "@@");
    opps[5][3] = "Proposal";
    // SRM: a vendor price for a product code that does not exist; a product left without a supplier; a cost above the sale price.
    const p0 = ds.products[rng.int(0, ds.products.length - 1)];
    vps.splice(3, 0, [vps[0][0], p0.code.slice(0, -1) + "X", vps[0][2], 1, vps[0][4]]);
    const orphan = ds.products.find((p) => ds.vendor_prices.filter((v) => v.product_code === p.code).length === 1 && p.code !== p0.code);
    if (orphan) vps = vps.filter((r) => r[1] !== orphan.code);
    const pricey = prodPur.find((r) => r[0] !== orphan?.code);
    const ps = ds.products.find((p) => p.code === pricey[0]);
    pricey[1] = Math.round(pesos(ps.sale_price) * 1.08);
    // ERP: a location written differently; a reorder rule with min > max.
    for (const i of [1, 4, 7]) if (stock[i]) stock[i][1] = "Stock";
    if (rules[2]) { const r = rules[2]; [r[1], r[2]] = [r[2], r[1]]; }
  }
  const crm = {
    README: [...readme("crm", ds, plant), ["Company: company_name, student_id, student_name"], ["Customers: " + custHead.join(", ")], ["Products: code, name, category, uom, sale_price, can_sell (1/0), demand_weight (how popular, relative)"], ["Opportunities: name, customer_code, expected_revenue, stage (New / Qualified / Proposition / Won), expected_close (yyyy-mm-dd)"],
      [""], ["Lifecycle stages: prospect, active, at_risk, lost.   Payment terms: IMM, 15D, 30D, 45D, 60D."], ["Demand profile: avg_qty_week = units this customer orders per week on average; variability_cv = standard deviation ÷ average; payment_delay_days = days the customer usually takes to pay."]],
    Company: [["company_name", "student_id", "student_name"], [c.name, c.student_id, c.student_name || ""]],
    Customers: [custHeadOut, ...cust],
    Products: [["code", "name", "category", "uom", "sale_price", "can_sell", "demand_weight"], ...prodSales],
    Opportunities: [["name", "customer_code", "expected_revenue", "stage", "expected_close"], ...opps],
  };
  const srm = {
    README: [...readme("srm", ds, plant), ["Suppliers: code, name, email, phone, city, rfc, kraljic_impact (1–5), kraljic_risk (1–5), payment_term, reliability_pct (share of deliveries on time in the last audit), defect_pct (% of units rejected)"],
      ["ProductsPurchasing: product_code, cost (standard cost per unit, MXN), can_purchase (1/0)"], ["VendorPrices: supplier_code, product_code, price (MXN per unit), min_qty, lead_time_days"],
      [""], ["Kraljic: profit impact = how much the purchase affects your margin; supply risk = how hard it is to find another supplier. Both ≥ 3 → strategic."]],
    Suppliers: [["code", "name", "email", "phone", "city", "rfc", "kraljic_impact", "kraljic_risk", "payment_term", "reliability_pct", "defect_pct"], ...sup],
    ProductsPurchasing: [["product_code", "cost", "can_purchase"], ...prodPur],
    VendorPrices: [["supplier_code", "product_code", "price", "min_qty", "lead_time_days"], ...vps],
  };
  const erp = {
    README: [...readme("erp", ds, plant), ["ProductsInventory: product_code, track_inventory (1 = stock-tracked), cost_method (standard)"], ["Stock: product_code, location (WH/Stock), counted_qty — the physical count; press Apply in the app to post it"],
      ["ReorderRules: product_code, min_qty, max_qty, auto (1 = automatic)"], ["PaymentTerms: code, name, days"],
      [""], ["Reorder rule (s, S): when the forecast falls below min (s), order up to max (S). To order = max − forecast."]],
    ProductsInventory: [["product_code", "track_inventory", "cost_method"], ...prodInv],
    Stock: [["product_code", "location", "counted_qty"], ...stock],
    ReorderRules: [["product_code", "min_qty", "max_qty", "auto"], ...rules],
    PaymentTerms: [["code", "name", "days"], ...terms],
  };
  return { crm, srm, erp };
}

/** Blank templates: headers + one example row (from the furniture demo). */
export function templateWorkbooks() {
  const ds = demoDataset();
  // One example row per sheet, all referring to each other (so the template itself imports cleanly).
  const vp = ds.vendor_prices[0];
  const product = ds.products.find((p) => p.code === vp.product_code);
  const supplier = ds.suppliers.find((x) => x.code === vp.supplier_code);
  const opp = ds.opportunities[0];
  const customer = ds.customers.find((c) => c.code === opp.customer_code);
  const small = { ...ds, customers: [customer], products: [product], opportunities: [opp], suppliers: [supplier], vendor_prices: [vp],
    stock: ds.stock.filter((x) => x.product_code === product.code).slice(0, 1),
    reorder_rules: [ds.reorder_rules.find((r) => r.product_code === product.code) || { product_code: product.code, min_qty: 5, max_qty: 15 }] };
  small.company = { ...ds.company, name: "My Company SA de CV", student_id: "A01234567" };
  return buildWorkbooks(small, { plant: false });
}

// ── load a dataset directly (demo company, catch-up files) ──────────────
/**
 * parts: any of "crm", "srm", "erp". The company must be initialised first
 * (initCompany) unless `init` is true.
 */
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
