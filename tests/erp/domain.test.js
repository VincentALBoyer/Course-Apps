/* Domain tests: business rules, the Odoo walkthrough acceptance case,
 * imports, generator, simulation, KPIs, exports and file round-trips. */
import { test, assert, eq, near, throws } from "./harness.js";
import { Store, loadSQL } from "../../website/erp/js/core/store.js?v=dev";
import { addDays, diffDays, parseCSV, toCSV, rngFrom, sha256Hex } from "../../website/erp/js/core/util.js?v=dev";
import { makeZip, crc32 } from "../../website/erp/js/core/zip.js?v=dev";
import * as D from "../../website/erp/js/domain/index.js?v=dev";

const SQL = await loadSQL("../../website/shared/vendor/sql-wasm.wasm");
const fresh = () => new Store(SQL);
function demo() { const S = fresh(); D.loadDataset(S, D.demoDataset()); return S; }
const pid = (S, code) => S.val("SELECT id FROM product WHERE code = ?", [code]);
const partner = (S, code) => S.val("SELECT id FROM partner WHERE code = ?", [code]);
const onHand = (S, code) => S.val("SELECT on_hand FROM stock_quant WHERE product_id = ?", [pid(S, code)]);
function advanceUntilArrived(S, pickingId, max = 60) {
  for (let i = 0; i < max; i++) {
    const k = S.get("SELECT arrival_date FROM picking WHERE id = ?", [pickingId]);
    if (S.today() >= k.arrival_date) return i;
    D.advanceDays(S, 1);
  }
  throw new Error("never arrived");
}

// ── core ─────────────────────────────────────────────────────────────────
test("util: dates, money, csv, sha256, rng", () => {
  eq(addDays("2027-01-11", 14), "2027-01-25");
  eq(diffDays("2027-01-11", "2027-02-11"), 31);
  eq(addDays("2028-02-28", 1), "2028-02-29");
  eq(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const a = rngFrom("x"), b = rngFrom("x");
  eq([a.random(), a.int(1, 6)], [b.random(), b.int(1, 6)]);
  const csv = toCSV([{ a: "x,y", b: 'q"t', c: "é" }]);
  assert(csv.startsWith("﻿"), "BOM");
  eq(parseCSV(csv), [["a", "b", "c"], ["x,y", 'q"t', "é"]]);
  eq(parseCSV("a;b\r\n1;2\r\n"), [["a", "b"], ["1", "2"]]);
});

test("store: schema, settings, nested transactions roll back", () => {
  const S = fresh();
  D.initCompany(S, { name: "Test SA", start_date: "2027-01-11" });
  eq(S.today(), "2027-01-11");
  eq(S.val("SELECT COUNT(*) FROM crm_stage"), 4);
  eq(S.val("SELECT COUNT(*) FROM payment_term"), 5);
  throws(() => S.tx(() => { S.insert("location", { code: "X", name: "x" }); S.tx(() => { throw new Error("boom"); }); }), "boom");
  eq(S.val("SELECT COUNT(*) FROM location"), 1, "outer rolled back");
  S.tx(() => {
    S.insert("location", { code: "Y", name: "y" });
    try { S.tx(() => { S.insert("location", { code: "Z", name: "z" }); throw new Error("inner"); }); } catch (e) { /* inner only */ }
  });
  eq(S.all("SELECT code FROM location ORDER BY id").map((r) => r.code), ["WH/Stock", "Y"], "savepoint keeps outer work");
});

test("store: console is read-only and one statement", () => {
  const S = demo();
  const r = S.query("SELECT code, name FROM product ORDER BY code LIMIT 3");
  eq(r.columns, ["code", "name"]);
  eq(r.rows.length, 3);
  throws(() => S.query("UPDATE product SET cost = 0"), "readonly|read-only|attempt to write");
  throws(() => S.query("SELECT 1; DELETE FROM product"), "one statement");
  eq(S.val("SELECT COUNT(*) FROM product WHERE cost = 0"), 0, "no write happened");
  S.tx(() => S.setSetting("x", "1")); // writes still work after the console
});

test("file round-trip: export → reopen keeps everything", () => {
  const S = demo();
  const bytes = S.export();
  assert(bytes[0] === 0x53 && bytes[1] === 0x51, "SQLite header");
  const R = new Store(SQL, bytes);
  for (const t of ["partner", "product", "vendor_price", "reorder_rule", "opportunity", "event_log"]) {
    eq(R.val(`SELECT COUNT(*) FROM ${t}`), S.val(`SELECT COUNT(*) FROM ${t}`), t);
  }
  eq(R.setting("schema_version"), "1");
  eq(R.val("PRAGMA foreign_keys"), 1, "FK on after reopen");
  eq(S.val("PRAGMA foreign_keys"), 1, "FK on after export");
  throws(() => new Store(SQL, new Uint8Array([1, 2, 3, 4])), "not|file|database");
});

// ── master data ──────────────────────────────────────────────────────────
test("demo company = Odoo test dataset", () => {
  const S = demo();
  eq(S.val("SELECT COUNT(*) FROM partner WHERE is_customer = 1"), 8);
  eq(S.val("SELECT COUNT(*) FROM partner WHERE is_vendor = 1"), 5);
  eq(S.val("SELECT COUNT(*) FROM product"), 10);
  eq(S.val("SELECT COUNT(*) FROM vendor_price"), 12);
  eq(S.val("SELECT COUNT(*) FROM reorder_rule"), 6);
  eq(S.val("SELECT COUNT(*) FROM opportunity"), 8);
  eq(onHand(S, "MES-JUN"), 1);
  eq(onHand(S, "SIL-VIS"), 40);
  eq(S.val("SELECT COUNT(*) FROM product WHERE view_sales AND view_purchase AND view_inventory"), 10, "three views");
  const dq = D.dataQuality(S);
  assert(dq.score >= 90, `DQ ${dq.score}`);
});

test("master data validation", () => {
  const S = demo();
  throws(() => D.savePartner(S, { code: "C001", name: "Dup", is_customer: 1 }), "already used");
  throws(() => D.savePartner(S, { code: "C099", name: "X", is_customer: 1, email: "bad@" }), "not valid");
  throws(() => D.savePartner(S, { code: "C099", name: "X" }), "customer, a vendor");
  throws(() => D.saveReorderRule(S, { product_id: pid(S, "LIB-5N"), min_qty: 5, max_qty: 2 }), "greater than or equal");
  throws(() => D.saveVendorPrice(S, { vendor_id: partner(S, "C001"), product_id: pid(S, "LIB-5N"), price: 100 }), "vendor");
  const id = D.savePartner(S, { code: "C099", name: "Nuevo Cliente", is_customer: 1, email: "a@b.mx" });
  eq(S.get("SELECT lifecycle_stage, source FROM partner WHERE id = ?", [id]), { lifecycle_stage: "prospect", source: "manual" });
  D.setCounted(S, pid(S, "LIB-5N"), 13);
  eq(D.applyInventory(S), 1);
  eq(onHand(S, "LIB-5N"), 13);
});

// ── sales ────────────────────────────────────────────────────────────────
test("sales totals: discount, IVA 16 %, margin", () => {
  const S = demo();
  const so = D.createQuotation(S, { partner_id: partner(S, "C006") });
  D.addSaleLine(S, so, { product_id: pid(S, "MES-JUN"), qty: 3, discount_pct: 10 });
  const o = D.orderDetail(S, so);
  eq(o.amount_untaxed, 3375000);
  eq(o.amount_tax, 540000);
  eq(o.amount_total, 3915000);
  eq(o.margin, 3375000 - 3 * 680000);
  near(o.margin_pct, (3375000 - 2040000) / 3375000);
  eq(o.lines[0].available, false, "only 1 in stock");
  eq(o.number, "S00001");
});

// ── the Odoo walkthrough (acceptance test) ───────────────────────────────
test("acceptance: 3 mesas with 1 in stock → To order 5 → full O2C + P2P chain", () => {
  const S = demo();
  const opp = S.val("SELECT id FROM opportunity WHERE partner_id = ? ", [partner(S, "C006")]);
  const so = D.newQuotationFromOpportunity(S, opp);
  D.addSaleLine(S, so, { product_id: pid(S, "MES-JUN"), qty: 3 });
  const { picking } = D.confirmSalesOrder(S, so);
  eq(S.get("SELECT status FROM opportunity WHERE id = ?", [opp]).status, "won", "opportunity won");
  let k = D.pickingDetail(S, picking.id);
  eq(k.number, "WH/OUT/00001");
  eq(k.state, "ready", "partially reserved");
  eq(k.moves[0].reserved_qty, 1);
  eq(D.forecastQty(S, pid(S, "MES-JUN")), -2, "forecast");
  const line = D.replenishmentList(S).find((r) => r.code === "MES-JUN");
  eq(line.to_order, 5, "To order = max 3 − forecast −2");
  eq(line.vendor, "Maderas Finas de Saltillo");
  const rfq = D.orderReplenishment(S, line.id);
  assert(!D.replenishmentList(S).some((r) => r.code === "MES-JUN"), "line gone once on an RFQ");
  const po = D.poDetail(S, rfq);
  eq([po.number, po.state, po.lines[0].qty, po.lines[0].unit_price], ["P00001", "rfq", 5, 680000]);
  const { picking: rec } = D.confirmPurchaseOrder(S, rfq);
  eq(S.val("SELECT expected_date FROM purchase_order WHERE id = ?", [rfq]), addDays("2027-01-11", 14));
  eq(D.forecastQty(S, pid(S, "MES-JUN")), 3, "forecast after PO");
  const recK = S.get("SELECT * FROM picking WHERE id = ?", [rec.id]);
  if (recK.arrival_date > S.today()) throws(() => D.validatePicking(S, rec.id), "not arrived");
  advanceUntilArrived(S, rec.id);
  D.validatePicking(S, rec.id);
  eq(onHand(S, "MES-JUN"), 6);
  k = D.pickingDetail(S, picking.id);
  eq(k.moves[0].reserved_qty, 3, "receipt re-runs reservation");
  // vendor bill, three-way match 100 %
  const bill = D.createVendorBill(S, rfq);
  eq(D.billCheck(S, bill).ok, true);
  D.postInvoice(S, bill);
  const m = D.threeWayMatch(S, rfq);
  eq(m.match_pct, 1);
  D.registerPayment(S, bill);
  eq(S.val("SELECT payment_state FROM invoice WHERE id = ?", [bill]), "paid");
  // deliver, invoice, get paid
  D.validatePicking(S, picking.id);
  eq(onHand(S, "MES-JUN"), 3);
  eq(S.val("SELECT delivered_qty FROM sale_line WHERE order_id = ?", [so]), 3);
  eq(S.val("SELECT COUNT(*) FROM nps_response WHERE sale_order_id = ?", [so]), 1, "NPS after delivery");
  const inv = D.createCustomerInvoice(S, so);
  eq(D.postInvoice(S, inv), "INV/2027/00001");
  eq(S.val("SELECT amount_total FROM invoice WHERE id = ?", [inv]), 3 * 1250000 * 1.16);
  D.registerPayment(S, inv, { amount: 2000000 });
  eq(S.val("SELECT payment_state FROM invoice WHERE id = ?", [inv]), "partial");
  D.registerPayment(S, inv);
  eq(S.val("SELECT payment_state FROM invoice WHERE id = ?", [inv]), "paid");
  throws(() => D.registerPayment(S, inv), "already paid");
  // Flow view: from the sales order we reach the PO, receipt, bill and payments
  const g = D.flowGraph(S, { type: "sale_order", id: so });
  const labels = g.nodes.map((n) => n.label);
  for (const l of ["S00001", "WH/OUT/00001", "P00001", "WH/IN/00001", "INV/2027/00001", "BILL/2027/00001", "PCUST/2027/00001", "PSUPP/2027/00001"]) assert(labels.includes(l), `flow has ${l}: ${labels}`);
  assert(g.nodes.some((n) => n.type === "opportunity"), "flow has the opportunity");
  assert(g.hasP2P, "P2P lane");
  const cps = D.checkpoints(S).find((c) => c.id === "ops");
  assert(cps.items[0].ok && cps.items[1].ok && cps.items[2].ok, "O2C, P2P and three-way match checkpoints");
  eq(D.verifyChain(S).ok, true);
});

test("invoicing follows delivered quantities; cancel releases reservation", () => {
  const S = demo();
  const so = D.createQuotation(S, { partner_id: partner(S, "C001") });
  D.addSaleLine(S, so, { product_id: pid(S, "SIL-VIS"), qty: 5 });
  D.confirmSalesOrder(S, so);
  throws(() => D.createCustomerInvoice(S, so), "Validate the delivery");
  eq(D.freeQty(S, pid(S, "SIL-VIS")), 35);
  D.cancelSalesOrder(S, so);
  eq(D.freeQty(S, pid(S, "SIL-VIS")), 40, "reservation released");
  throws(() => D.addSaleLine(S, so, { product_id: pid(S, "SIL-VIS"), qty: 1 }), "Only quotations");
  D.resetToQuotation(S, so);
  D.confirmSalesOrder(S, so);
  const k = S.get("SELECT id FROM picking WHERE origin_id = ? AND state = 'ready'", [so]);
  D.validatePicking(S, k.id);
  throws(() => D.cancelSalesOrder(S, so), "already done");
  S.tx(() => S.setSetting("invoice_policy", "ordered"));
});

test("backorder vs no backorder", () => {
  const S = demo();
  const mk = () => {
    const so = D.createQuotation(S, { partner_id: partner(S, "C002") });
    D.addSaleLine(S, so, { product_id: pid(S, "ESC-160"), qty: 3 });
    return { so, k: D.confirmSalesOrder(S, so).picking.id };
  };
  const a = mk();                                   // 4 in stock → reserves 3
  const b = mk();                                   // reserves 1
  eq(D.pickingDetail(S, b.k).moves[0].reserved_qty, 1);
  assert(D.needsBackorder(S, b.k), "needs backorder");
  const { backorder } = D.validatePicking(S, b.k, { backorder: true });
  assert(backorder && backorder.number === "WH/OUT/00003", "backorder created");
  eq(S.val("SELECT demand_qty FROM move WHERE picking_id = ?", [backorder.id]), 2);
  eq(S.val("SELECT state FROM picking WHERE id = ?", [backorder.id]), "waiting");
  D.validatePicking(S, a.k);
  const c = mk();                                   // nothing left → waiting
  eq(S.val("SELECT state FROM picking WHERE id = ?", [c.k]), "waiting");
  throws(() => D.validatePicking(S, c.k), "Nothing to deliver");
  D.setCounted(S, pid(S, "ESC-160"), 1); D.applyInventory(S);
  D.reserveProduct(S, pid(S, "ESC-160"));
  // FIFO: the older backorder gets the unit first (same scheduled date, lower id)
  eq(S.val("SELECT reserved_qty FROM move WHERE picking_id = ?", [backorder.id]), 1);
  D.validatePicking(S, backorder.id, { backorder: false });
  eq(S.val("SELECT COUNT(*) FROM picking WHERE backorder_of = ?", [backorder.id]), 0, "no backorder: rest cancelled");
  eq(S.val("SELECT delivered_qty FROM sale_line WHERE order_id = ?", [b.so]), 2);
});

test("vendor choice: cheapest valid price, min qty, ties on lead time; RFQ grouping", () => {
  const S = demo();
  eq(D.chooseVendor(S, pid(S, "SIL-ERG"), 10).vp.vendor_code, "V004", "Bajío needs 20");
  eq(D.chooseVendor(S, pid(S, "SIL-ERG"), 25).vp.vendor_code, "V005", "Bajío cheaper above 20");
  eq(D.chooseVendor(S, pid(S, "ESC-ELV"), 2).vp.vendor_code, "V001");
  eq(D.chooseVendor(S, pid(S, "ESC-ELV"), 12).vp.vendor_code, "V005");
  // tie on price → shortest lead time
  D.saveVendorPrice(S, { vendor_id: partner(S, "V001"), product_id: pid(S, "LIB-5N"), price: 98000, min_qty: 1, lead_time_days: 3 });
  eq(D.chooseVendor(S, pid(S, "LIB-5N"), 5).vp.vendor_code, "V001");
  // RFQ grouping per vendor (V002 sells ESC-120 and ESC-160)
  const r1 = D.createRFQ(S, { vendor_id: partner(S, "V002") });
  D.saveReorderRule(S, { product_id: pid(S, "ESC-120"), min_qty: 20, max_qty: 25 });
  const lines = D.replenishmentList(S);
  const a = D.orderReplenishment(S, lines.find((l) => l.code === "ESC-120").id);
  const b = D.orderReplenishment(S, lines.find((l) => l.code === "ESC-160").id);
  eq([a, b], [r1, r1], "same open RFQ");
  eq(S.val("SELECT COUNT(*) FROM purchase_line WHERE order_id = ?", [r1]), 2);
  D.addPurchaseLine(S, r1, { product_id: pid(S, "ESC-120"), qty: 2 });
  eq(S.val("SELECT COUNT(*) FROM purchase_line WHERE order_id = ?", [r1]), 2, "same product merges");
});

test("automatic reorder rule creates the RFQ by itself; snooze hides the line", () => {
  const S = demo();
  const rule = S.val("SELECT id FROM reorder_rule WHERE product_id = ?", [pid(S, "ARC-4C")]);
  D.setRuleAuto(S, rule, true);
  const so = D.createQuotation(S, { partner_id: partner(S, "C001") });
  D.addSaleLine(S, so, { product_id: pid(S, "ARC-4C"), qty: 5 });
  D.confirmSalesOrder(S, so); // forecast 6 − 5 = 1 < 4 → order 12 − 1 = 11
  const pl = S.get("SELECT l.qty, o.origin FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id WHERE l.product_id = ?", [pid(S, "ARC-4C")]);
  eq(pl, { qty: 11, origin: "auto-replenishment" });
  const r2 = S.val("SELECT id FROM reorder_rule WHERE product_id = ?", [pid(S, "SIL-EJE")]);
  assert(D.replenishmentList(S).some((l) => l.id === r2));
  D.snoozeRule(S, r2, 7);
  assert(!D.replenishmentList(S).some((l) => l.id === r2), "snoozed");
});

test("three-way match: vendor bills 6 instead of 5 → payment blocked until fixed", () => {
  const S = demo();
  const rfq = D.createRFQ(S, { vendor_id: partner(S, "V001") });
  D.addPurchaseLine(S, rfq, { product_id: pid(S, "ARC-4C"), qty: 5 });
  const { picking } = D.confirmPurchaseOrder(S, rfq);
  advanceUntilArrived(S, picking.id);
  D.validatePicking(S, picking.id, { rejected: { [S.val("SELECT id FROM move WHERE picking_id = ?", [picking.id])]: 1 } });
  eq(S.get("SELECT received_qty, rejected_qty FROM purchase_line WHERE order_id = ?", [rfq]), { received_qty: 4, rejected_qty: 1 }, "quality rejection");
  D.scheduleEvent(S, { on_date: S.today(), type: "bill_error", data: { vendor_id: partner(S, "V001"), qty_delta: 2 } });
  D.advanceDays(S, 1);
  const bill = D.createVendorBill(S, rfq);
  eq(S.val("SELECT qty FROM invoice_line WHERE invoice_id = ?", [bill]), 6, "vendor billed 6");
  eq(D.billCheck(S, bill).ok, false);
  D.postInvoice(S, bill);
  eq(D.threeWayMatch(S, rfq).ok, false);
  throws(() => D.registerPayment(S, bill), "three-way match");
  D.reverseBill(S, bill, "billed 6, received 4");
  const bill2 = D.createVendorBill(S, rfq);
  eq(S.val("SELECT qty FROM invoice_line WHERE invoice_id = ?", [bill2]), 4, "corrected bill");
  D.postInvoice(S, bill2);
  D.registerPayment(S, bill2);
  eq(D.threeWayMatch(S, rfq).match_pct, 1);
  // draft correction path
  const rfq2 = D.createRFQ(S, { vendor_id: partner(S, "V003") });
  D.addPurchaseLine(S, rfq2, { product_id: pid(S, "PAN-ACU"), qty: 3 });
  const p2 = D.confirmPurchaseOrder(S, rfq2).picking;
  advanceUntilArrived(S, p2.id);
  D.validatePicking(S, p2.id);
  const b3 = D.createVendorBill(S, rfq2);
  const l3 = S.val("SELECT id FROM invoice_line WHERE invoice_id = ?", [b3]);
  D.updateInvoiceLine(S, l3, { unit_price: 75000 });
  eq(D.billCheck(S, b3).ok, false, "price mismatch");
  D.updateInvoiceLine(S, l3, { unit_price: 70000 });
  eq(D.billCheck(S, b3).ok, true);
  D.postInvoice(S, b3);
  D.registerPayment(S, b3);
});

test("override payment with a reason goes to the decision log", () => {
  const S = demo();
  const rfq = D.createRFQ(S, { vendor_id: partner(S, "V003") });
  D.addPurchaseLine(S, rfq, { product_id: pid(S, "PAN-ACU"), qty: 2 });
  const p = D.confirmPurchaseOrder(S, rfq).picking;
  advanceUntilArrived(S, p.id);
  D.validatePicking(S, p.id);
  const b = D.createVendorBill(S, rfq);
  D.updateInvoiceLine(S, S.val("SELECT id FROM invoice_line WHERE invoice_id = ?", [b]), { qty: 3 });
  D.postInvoice(S, b);
  D.registerPayment(S, b, { override_reason: "Third unit arrives next week, agreed with the vendor" });
  eq(S.val("SELECT COUNT(*) FROM decision_log"), 1);
});

// ── CRM ──────────────────────────────────────────────────────────────────
test("CRM: stages, won, lost needs a reason, activities, KPIs", () => {
  const S = demo();
  const stages = D.stages(S);
  const opp = S.val("SELECT id FROM opportunity WHERE partner_id = ?", [partner(S, "C004")]);
  D.moveStage(S, opp, stages[2].id);
  eq(S.get("SELECT probability, status FROM opportunity WHERE id = ?", [opp]), { probability: 60, status: "open" });
  D.moveStage(S, opp, stages[3].id);
  eq(S.val("SELECT status FROM opportunity WHERE id = ?", [opp]), "won");
  const opp2 = S.val("SELECT id FROM opportunity WHERE partner_id = ?", [partner(S, "C007")]);
  throws(() => D.markLost(S, opp2, ""), "reason");
  D.markLost(S, opp2, "Price too high");
  throws(() => D.newQuotationFromOpportunity(S, opp2), "lost");
  D.restoreOpportunity(S, opp2);
  D.addActivity(S, opp2, { type: "call", summary: "Call back the buyer" });
  const crm = D.crmKpis(S).list;
  eq(crm.find((k) => k.key === "win_rate").value, 1);
  D.markLost(S, opp2, "Chose a competitor");
  eq(crm.length, 5);
  near(D.crmKpis(S).list.find((k) => k.key === "win_rate").value, 0.5);
  const so = D.newQuotationFromOpportunity(S, S.val("SELECT id FROM opportunity WHERE partner_id = ?", [partner(S, "C001")]));
  eq(S.val("SELECT COUNT(*) FROM sale_line WHERE order_id = ?", [so]), 0, "opportunity has no product lines (teaching point)");
});

// ── imports ──────────────────────────────────────────────────────────────
/** Import { entity: array-of-arrays in the template format } in the order of the app. */
function importAll(S, files, policies = {}) {
  const report = [];
  for (const entity of D.IMPORT_ORDER) {
    if (!files[entity]) continue;
    const parsed = D.parseSheet(files[entity]);
    const mapping = D.autoMap(entity, parsed.columns);
    const res = D.testImport(S, entity, parsed, mapping, policies[entity] || {});
    report.push({ entity, res });
    if (res.ok) D.runImport(S, res, `${entity}.xlsx`);
    if (entity === "stock") D.applyInventory(S);
  }
  return report;
}

test("templates: every column of every template maps to its field by itself; guideline lists them", () => {
  const S = demo();
  for (const id of D.IMPORT_ORDER) {
    const sheets = D.templateSheets(S, id);
    const [sheet, guide] = Object.entries(sheets);
    eq(sheet[0], D.ENTITIES[id].sheet);
    const cols = D.parseSheet([sheet[1][0], sheet[1][0].map(() => "x")]).columns;
    const mapping = D.autoMap(id, cols);
    eq(Object.values(mapping), D.ENTITIES[id].fields.map((f) => f.key), id);
    eq(guide[1].length - 5, D.ENTITIES[id].fields.length, `${id} guideline rows`);
  }
  const pt = D.templateSheets(S, "customers").Guideline.find((r) => r[0] === "payment_term");
  assert(/IMM, 15D, 30D/.test(pt[3]), "the guideline lists the payment terms of the company");
});

test("import: the clean template data of every industry gives the same company as the generator", () => {
  for (const ind of D.PACK_IDS) {
    const ds = D.generateCompany(ind, "A01234567", { companyName: "Typed Name SA" });
    const A = fresh(); D.loadDataset(A, ds);
    const B = fresh(); D.companyAtStage(B, { industry: ind, studentId: "A01234567", companyName: "Typed Name SA", stage: 0 });
    const report = importAll(B, D.templateData(ds));
    for (const r of report) assert(r.res.ok, `${ind}/${r.entity}: ${JSON.stringify(r.res.globalErrors)} ${JSON.stringify(r.res.rows.filter((x) => x.errors.length).slice(0, 2))}`);
    for (const t of ["partner", "product", "vendor_price", "reorder_rule", "opportunity"]) eq(B.val(`SELECT COUNT(*) FROM ${t}`), A.val(`SELECT COUNT(*) FROM ${t}`), `${ind} ${t}`);
    eq(B.val("SELECT SUM(on_hand) FROM stock_quant"), A.val("SELECT SUM(on_hand) FROM stock_quant"), `${ind} stock`);
    eq(B.val("SELECT SUM(cost) FROM product"), A.val("SELECT SUM(cost) FROM product"), `${ind} costs`);
    eq(B.val("SELECT SUM(reliability) FROM partner"), A.val("SELECT SUM(reliability) FROM partner"), `${ind} reliability`);
    eq(B.val("SELECT group_concat(s.name) FROM opportunity o JOIN crm_stage s ON s.id = o.stage_id ORDER BY o.id"), A.val("SELECT group_concat(s.name) FROM opportunity o JOIN crm_stage s ON s.id = o.stage_id ORDER BY o.id"), `${ind} stages`);
    eq(B.val("SELECT COUNT(*) FROM partner WHERE source = 'import'"), 13);
    eq(D.dataQuality(B).score, D.dataQuality(A).score, `${ind} same data quality`);
  }
});

test("raw data: old formats and planted errors; a raw sheet mapped by hand is refused value by value", () => {
  const ds = D.generateCompany("autoparts", "A00999888");
  const raw = D.rawDataWorkbook(ds);
  eq(Object.keys(raw), D.RAW_SHEETS);
  const rows = (sheet) => raw[sheet].slice(1);
  const codes = new Set(ds.products.map((p) => p.code));
  eq(rows("Clientes").length, ds.customers.length + 1, "one duplicate customer");
  assert(rows("Clientes").some((r) => /@@/.test(r[2])), "a mistyped email");
  assert(rows("Oportunidades").every((r) => ["Nuevo", "Calificado", "Propuesta", "Ganado"].includes(r[4])), "stages in Spanish");
  assert(rows("Oportunidades").every((r) => ds.customers.some((c) => c.name === r[1])), "customers by name");
  assert(rows("Lista de precios").every((r) => / días$/.test(r[5])), "lead times as text");
  assert(rows("Lista de precios").some((r) => !codes.has(r[1])), "an unknown product code");
  assert([...codes].some((c) => !rows("Lista de precios").some((r) => r[1] === c)), "a product without a supplier");
  assert(rows("Catálogo").some((r) => r[5] > r[4]), "a cost above the sale price");
  assert(rows("Conteo físico").some((r) => r[2] === "Almacén"), "an old location name");
  assert(rows("Mín y máx").some((r) => r[2] > r[3]), "min > max");
  const clean = D.rawDataWorkbook(ds, { plant: false });
  eq(clean["Clientes"].length, ds.customers.length + 1, "no planted error without plant");
  assert(D.rawDataWorkbook(D.generateCompany("autoparts", "A00999888", { companyName: "Refacciones Ana" }))["Léeme"][0][0].startsWith("Refacciones Ana"));

  // The raw customers sheet, uploaded as it is: some columns map by name, the rest by hand…
  const S = fresh(); D.initCompany(S, { name: "X", start_date: ds.company.start_date });
  const parsed = D.parseSheet(raw["Clientes"]);
  const mapping = D.autoMap("customers", parsed.columns);
  const col = (name) => parsed.columns.find((c) => c.name === name).index;
  eq(mapping[col("RFC")], "rfc");
  eq(mapping[col("No. cliente")], null);
  let res = D.testImport(S, "customers", parsed, mapping);
  assert(res.globalErrors.some((g) => /Required field "Code"/.test(g)), "code not mapped yet");
  Object.assign(mapping, { [col("No. cliente")]: "code", [col("Razón social")]: "name", [col("Correo electrónico")]: "email", [col("Estatus")]: "lifecycle_stage", [col("Condición de pago")]: "customer_term_id" });
  res = D.testImport(S, "customers", parsed, mapping);
  // …and the values in the old formats are refused: the student must convert them.
  const msgs = res.rows.flatMap((r) => r.errors.map((e) => e.message)).join("\n");
  assert(/"Activo" is not a valid value/.test(msgs), msgs.slice(0, 300));
  assert(/No matching record found for "30 días"|No matching record found for "15 días"|No matching record found for "45 días"/.test(msgs), msgs.slice(0, 300));
  assert(/is not a valid email/.test(msgs));
  assert(res.rows.some((r) => r.warnings.some((w) => /duplicate/i.test(w.message))), "duplicate customer warned");
  throws(() => D.runImport(S, res), "Fix the errors");
  eq(S.val("SELECT COUNT(*) FROM partner"), 0, "nothing imported (all or nothing)");
});

test("import: wrong import order → no matching record (supplier not imported yet)", () => {
  const files = D.templateData(D.demoDataset());
  const S = fresh(); D.initCompany(S, { name: "X" });
  const p = D.parseSheet(files.vendor_prices);
  const res = D.testImport(S, "vendor_prices", p, D.autoMap("vendor_prices", p.columns));
  assert(!res.ok);
  const e = res.rows[0].errors.find((x) => x.field === "vendor_id");
  assert(/No matching record found for "V\d+" in field "Supplier"/.test(e.message), e.message);
  eq(e.possible, []);
  // CSV upload, semicolon separated, with an unmapped required field
  const csv = D.parseSheet(parseCSV("codigo;nombre\nV9;Proveedor"));
  const r2 = D.testImport(S, "suppliers", csv, D.autoMap("suppliers", csv.columns));
  assert(r2.ok, JSON.stringify(r2.globalErrors));
  const r3 = D.testImport(S, "suppliers", csv, { 0: "code", 1: null });
  assert(r3.globalErrors.some((g) => /Required field "Name"/.test(g)));
});

// ── generator ────────────────────────────────────────────────────────────
test("generator: deterministic, unique per student, every pack loads", () => {
  const a = JSON.stringify(D.generateCompany("pharma", "A011"));
  eq(JSON.stringify(D.generateCompany("pharma", "a011")), a, "same id (case-insensitive) → same company");
  assert(JSON.stringify(D.generateCompany("pharma", "A012")) !== a, "different id → different company");
  for (const ind of D.PACK_IDS) {
    for (const sid of ["A01000001", "A01999999"]) {
      const ds = D.generateCompany(ind, sid);
      eq(ds.products.length, 10, ind);
      eq(ds.customers.length, 8, ind);
      eq(ds.suppliers.length, 5, ind);
      assert(ds.vendor_prices.length >= 13, `${ind} vendor prices`);
      assert(ds.products.every((p) => p.cost > 0 && p.cost < p.sale_price), `${ind} margins`);
      assert(ds.products.every((p) => ds.vendor_prices.some((v) => v.product_code === p.code)), `${ind} supplier per product`);
      assert(ds.reorder_rules.every((r) => r.min_qty >= 1 && r.max_qty > r.min_qty), `${ind} rules`);
      const S = fresh(); D.loadDataset(S, ds);
      const dq = D.dataQuality(S);
      assert(dq.score >= 90, `${ind} DQ ${dq.score}`);
      eq(Object.keys(D.rawDataWorkbook(ds)), D.RAW_SHEETS, ind);
    }
  }
});

// ── simulation, KPIs, exports ────────────────────────────────────────────
function simulated(weeks = 4) {
  const S = demo();
  D.simulateWeeks(S, weeks);
  return S;
}

test("simulation: orders flow end to end and are deterministic", () => {
  const S = simulated(4);
  eq(S.today(), addDays("2027-01-11", 28));
  eq(S.setting("phase"), "operations");
  const n = (sql) => S.val(sql);
  assert(n("SELECT COUNT(*) FROM sale_order WHERE origin = 'simulation'") >= 15, "orders");
  assert(n("SELECT COUNT(*) FROM picking WHERE type = 'out' AND state = 'done'") >= 10, "deliveries");
  assert(n("SELECT COUNT(*) FROM picking WHERE type = 'in' AND state = 'done'") >= 3, "receipts");
  assert(n("SELECT COUNT(*) FROM invoice WHERE type = 'out' AND state = 'posted'") >= 10, "invoices");
  assert(n("SELECT COUNT(*) FROM invoice WHERE type = 'in' AND state = 'posted'") >= 3, "bills");
  assert(n("SELECT COUNT(*) FROM payment") >= 5, "payments");
  assert(n("SELECT COUNT(*) FROM nps_response") >= 5, "NPS");
  eq(n("SELECT COUNT(DISTINCT date) FROM stock_snapshot"), 28);
  assert(n("SELECT MIN(on_hand) FROM stock_quant") >= 0, "never negative stock");
  eq(D.verifyChain(S).ok, true);
  const k1 = JSON.stringify(D.allKpis(S).groups);
  const k2 = JSON.stringify(D.allKpis(simulated(4)).groups);
  eq(k1, k2, "same company → same simulation");
  const S2 = demo(); D.simulateWeeks(S2, 2); D.simulateWeeks(S2, 2);
  eq(JSON.stringify(D.allKpis(S2).groups), k1, "2 + 2 weeks = 4 weeks");
});

test("KPIs: formulas reproduce from the raw numbers", () => {
  const S = simulated(6);
  const k = D.allKpis(S);
  const get = (key) => k.groups.flatMap((g) => g.list).find((x) => x.key === key).value;
  const { raw, period } = k;
  near(get("dio"), (raw.avg_inventory / raw.cogs) * period.days, 1e-9);
  near(get("dso"), (raw.ar / raw.revenue) * period.days, 1e-9);
  near(get("dpo"), (raw.ap / raw.purchases) * period.days, 1e-9);
  near(get("c2c"), get("dio") + get("dso") - get("dpo"), 1e-9);
  near(get("turnover"), raw.cogs / raw.avg_inventory, 1e-9);
  for (const key of ["dio", "dso", "dpo", "otif", "supplier_on_time", "defect_rate", "avg_lead_time", "nps", "clv", "win_rate"]) {
    const v = get(key);
    assert(v !== null && Number.isFinite(v), `${key} = ${v}`);
  }
  const otif = get("otif");
  assert(otif >= 0 && otif <= 1);
  // independent SQL for the NPS
  const n = S.get("SELECT COUNT(*) AS n, SUM(score >= 9) AS p, SUM(score <= 6) AS d FROM nps_response");
  near(get("nps"), ((n.p - n.d) / n.n) * 100, 1e-9);
  // scorecard sums match the totals
  const sc = k.scorecard;
  eq(sc.reduce((s, r) => s + r.receipts, 0), S.val("SELECT COUNT(*) FROM picking WHERE type = 'in' AND state = 'done'"));
});

test("exports: event log, star schema, zip, deliverable", () => {
  const S = simulated(3);
  const log = D.eventLog(S);
  assert(log.length > 50);
  eq(Object.keys(log[0]), D.EVENT_LOG_COLUMNS);
  const acts = new Set(log.map((r) => r.activity));
  for (const a of ["Create SO", "Delivery", "Customer Invoice", "Customer Payment", "Create PO", "Goods Receipt", "Vendor Bill"]) assert(acts.has(a), `activity ${a}`);
  assert(log.every((r) => r.case_id && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/.test(r.timestamp)), "case ids and timestamps");
  const csv = D.eventLogCSV(S);
  eq(parseCSV(csv)[0], D.EVENT_LOG_COLUMNS);
  const star = D.starSchema(S);
  for (const t of ["fact_sales_line", "fact_purchase_line", "fact_stock_move", "fact_invoice", "fact_payment", "dim_product", "dim_customer", "dim_supplier", "dim_date", "dim_stage"]) assert(star[t] && star[t].length, t);
  eq(star.dim_date.length, 22);
  const ids = new Set(star.dim_product.map((r) => r.product_id));
  assert(star.fact_sales_line.every((r) => ids.has(r.product_id)), "FK product");
  const dates = new Set(star.dim_date.map((r) => r.date_key));
  assert(star.fact_invoice.every((r) => dates.has(r.invoice_date_key)), "FK date");
  const zip = makeZip([{ name: "a.csv", data: "x,y\n1,2\n" }, { name: "b.txt", data: "é" }]);
  eq([zip[0], zip[1], zip[2], zip[3]], [0x50, 0x4b, 0x03, 0x04]);
  eq(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const html = D.deliverableHTML(S);
  assert(html.includes("Muebles Norte SA") && html.includes("Data quality"), "deliverable");
  // workbook round-trip through SheetJS
  const raw = D.rawDataWorkbook(D.demoDataset(), { plant: false });
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(raw)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  const back = XLSX.read(bytes, { type: "array" });
  eq(back.SheetNames, D.RAW_SHEETS, "accented sheet names survive");
  const aoa = XLSX.utils.sheet_to_json(back.Sheets["Lista de precios"], { header: 1, raw: true });
  eq(aoa.length, 13);
  eq(aoa[1].slice(0, 2), ["Ergonomía Industrial SA", "SIL-ERG"]);
  eq(aoa[1].slice(3), [1200, 1, "5 días"]);
});

test("challenges: role-based incidents apply, fire and are answered", () => {
  const S = simulated(2);
  const roles = D.resolveRoles(S);
  for (const r of ["best_product", "main_supplier", "strategic_supplier", "top_customer", "second_customer"]) assert(roles[r], r);
  for (const c of D.CHALLENGES) D.applyChallenge(S, c.id);
  throws(() => D.applyChallenge(S, "s1-churn"), "already applied");
  eq(S.val("SELECT lifecycle_stage FROM partner WHERE id = ?", [roles.second_customer.id]), "lost", "churn fired");
  assert(S.val("SELECT counted FROM stock_quant WHERE product_id = ?", [roles.best_product.id]) !== null, "count waiting to be applied");
  const before = S.val("SELECT SUM(price) FROM vendor_price WHERE vendor_id = ?", [roles.strategic_supplier.id]);
  assert(before > 0);
  D.simulateWeeks(S, 2);
  assert(S.val("SELECT COUNT(*) FROM sale_order WHERE partner_id = ? AND order_date > ?", [roles.second_customer.id, addDays(S.today(), -13)]) === 0, "churned customer stops ordering");
  const list = D.challengeList(S);
  for (const c of list) {
    assert(c.applied);
    for (const q of c.questions) D.saveChallengeAnswer(S, c.row.id, q.id, "My answer");
  }
  const cp = D.checkpoints(S).find((c) => c.id === "ops").items.find((i) => /incident/.test(i.label));
  eq(cp.ok, true);
});

test("hash chain detects tampering; ACID demo; EDI exchange", () => {
  const S = demo();
  eq(D.verifyChain(S).ok, true);
  const T = S.clone();
  T.run("UPDATE event_log SET message = 'tampered' WHERE id = 3");
  eq(D.verifyChain(T), { ok: false, brokenAt: 3, total: T.val("SELECT COUNT(*) FROM event_log") });
  // ACID
  const rfq = D.createRFQ(S, { vendor_id: partner(S, "V002") });
  D.addPurchaseLine(S, rfq, { product_id: pid(S, "LIB-5N"), qty: 4 });
  const k = D.confirmPurchaseOrder(S, rfq).picking.id;
  const atomic = D.crashDemo(S, k, { atomic: true });
  eq(atomic.consistent, true);
  eq(atomic.after.on_hand, atomic.before.on_hand);
  const broken = D.crashDemo(S, k, { atomic: false });
  eq(broken.consistent, false);
  eq(broken.after.on_hand, broken.before.on_hand + 4);
  eq(onHand(S, "LIB-5N"), 15, "real company untouched");
  // EDI: my PO → the other company's quotation
  const msg = D.exportMessage(S, "purchase_order", rfq);
  eq(msg.msg_type, "ORDERS");
  const B = demo();
  B.tx(() => B.setSetting("company_name", "Maderas Finas de Saltillo"));
  const { quotation } = D.importMessage(B, JSON.parse(JSON.stringify(msg)));
  const q = D.orderDetail(B, quotation);
  eq([q.state, q.lines[0].code, q.lines[0].qty, q.partner_name], ["quotation", "LIB-5N", 4, "Muebles Norte SA"]);
  throws(() => D.importMessage(B, { ...msg, lines: [{ product_code: "NOPE-1", qty: 1 }] }), "same product codes");
});

test("company at a set-up stage: typed name, same data for the same industry + ID", () => {
  const counts = (S) => S.get("SELECT (SELECT COUNT(*) FROM partner WHERE is_customer = 1) AS c, (SELECT COUNT(*) FROM partner WHERE is_vendor = 1) AS v, (SELECT COUNT(*) FROM reorder_rule) AS r");
  const at = (stage, companyName = "") => D.companyAtStage(fresh(), { industry: "pharma", studentId: "a01234567", studentName: "Ana", companyName, stage });
  const S0 = at(0, "  Farmacias Ana SA  ");
  eq(D.companyInfo(S0).company_name, "Farmacias Ana SA");
  eq(D.companyInfo(S0).student_id, "A01234567");
  eq(counts(S0), { c: 0, v: 0, r: 0 }, "stage 0 is empty: the student imports the workbooks");
  const S1 = at(1), S2 = at(2), S3 = at(3);
  assert(counts(S1).c > 0 && counts(S1).v === 0, "CRM done");
  assert(counts(S2).v > 0 && counts(S2).r === 0, "CRM + SRM done");
  assert(counts(S3).r > 0, "set-up complete");
  eq(D.companyInfo(S3).seed, D.companyInfo(S0).seed, "same seed at every stage");
  eq(D.companyInfo(S1).company_name, D.generateCompany("pharma", "A01234567").company.name, "no typed name → generated name");
  const raw = D.rawDataWorkbook(D.generateCompany("pharma", "A01234567", { companyName: "Farmacias Ana SA" }));
  assert(raw["Léeme"][0][0].startsWith("Farmacias Ana SA"), "the raw data carries the typed name");
  eq(S0.val("SELECT COUNT(*) FROM sqlite_master WHERE name = 'sql_answer'"), 0);
});

test("checkpoints: the set-up stages can be completed on the demo company", () => {
  const S = demo();
  D.savePartner(S, { code: "C100", name: "Cliente a mano", is_customer: 1, email: "a@b.mx", phone: "+52 81 1234 5678", city: "Monterrey", segment: "Corporate", demand_avg_week: 2, demand_cv: 0.3 });
  D.saveProduct(S, { code: "NEW-1", name: "Producto nuevo 1", sale_price: 100000, cost: 50000 }, null, "sales");
  D.saveProduct(S, { code: "NEW-2", name: "Producto nuevo 2", sale_price: 200000, cost: 90000 }, null, "sales");
  for (const c of ["NEW-1", "NEW-2"]) {
    D.saveProduct(S, { cost: c === "NEW-1" ? 50000 : 90000 }, pid(S, c), "purchase");
    D.saveVendorPrice(S, { vendor_id: partner(S, "V001"), product_id: pid(S, c), price: c === "NEW-1" ? 50000 : 90000, min_qty: 1, lead_time_days: 5 });
    D.saveProduct(S, { track_inventory: 1 }, pid(S, c), "inventory");
    D.saveReorderRule(S, { product_id: pid(S, c), min_qty: 2, max_qty: 6 });
  }
  const opps = S.all("SELECT id FROM opportunity ORDER BY id").map((r) => r.id);
  D.moveStage(S, opps[0], D.stages(S)[1].id);
  D.addActivity(S, opps[0], { summary: "Demo" });
  D.newQuotationFromOpportunity(S, opps[0]);
  D.markLost(S, opps[1], "Budget cut");
  D.createRFQ(S, { vendor_id: partner(S, "V002") });
  D.addDecision(S, { topic: "supplier choice", decision: "Bajío for big chair orders", reason: "4% cheaper above 20 units" });
  const cps = Object.fromEntries(D.checkpoints(S).map((c) => [c.id, c]));
  const fails = (id) => cps[id].items.filter((i) => !i.ok).map((i) => i.label);
  eq(fails("crm"), []);
  eq(fails("srm"), []);
  eq(fails("erp"), []);
  eq(fails("mid"), []);
});
