/* Master-data quality score and session checkpoints (what the student
 * must have done in each session; shown before submitting the file). */
import { isEmail, isPhone, isRFC, norm, UserError } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { SQL_SETS } from "./sqlsets.js?v=dev";
import { verifyChain } from "./core.js?v=dev";

/**
 * Data-quality checks. Each check counts records that pass; the score is
 * the share of all record checks that pass (0–100).
 */
/** Session 3 gate. The planted workbook errors leave the score around 91: students must fix them. */
export const DQ_TARGET = 95;

export function dataQuality(S) {
  const checks = [];
  const add = (id, label, records, test, fix) => {
    const issues = [];
    let pass = 0;
    for (const r of records) {
      const msg = test(r);
      if (msg) issues.push({ id: r.id, code: r.code, name: r.name, message: msg, type: r._type });
      else pass++;
    }
    checks.push({ id, label, total: records.length, pass, issues, fix });
  };
  const customers = S.all("SELECT *, 'partner' AS _type FROM partner WHERE is_customer = 1 AND active = 1");
  const vendors = S.all("SELECT *, 'partner' AS _type FROM partner WHERE is_vendor = 1 AND active = 1");
  const products = S.all(`SELECT p.*, 'product' AS _type,
      (SELECT COUNT(*) FROM vendor_price v WHERE v.product_id = p.id) AS n_vendors,
      (SELECT COUNT(*) FROM reorder_rule r WHERE r.product_id = p.id) AS n_rules
    FROM product p WHERE p.active = 1`);

  add("customer_contact", "Customers have a valid email, phone and city", customers, (c) =>
    !isEmail(c.email) ? "missing or invalid email" : !isPhone(c.phone) ? "missing or invalid phone" : !c.city ? "missing city" : null, "Contacts");
  add("customer_rfc", "Customer RFC (tax id) is valid when given", customers.filter((c) => c.rfc), (c) => (isRFC(c.rfc) ? null : `invalid RFC "${c.rfc}"`), "Contacts");
  add("customer_profile", "Customers have a segment and a demand profile", customers, (c) =>
    !c.segment ? "missing segment" : !(c.demand_avg_week >= 0) || c.demand_avg_week === null ? "missing average quantity per week" : c.demand_cv === null ? "missing demand variability" : null, "Contacts");
  add("vendor_contact", "Vendors have a valid email and phone", vendors, (v) => (!isEmail(v.email) ? "missing or invalid email" : !isPhone(v.phone) ? "missing or invalid phone" : null), "Contacts");
  add("vendor_kraljic", "Vendors have Kraljic scores (profit impact, supply risk)", vendors, (v) => (!v.kraljic_impact || !v.kraljic_risk ? "Kraljic scores missing" : null), "Purchase → Vendors");
  add("vendor_prices", "Vendors have at least one price", vendors, (v) => (S.val("SELECT COUNT(*) FROM vendor_price WHERE vendor_id = ?", [v.id]) ? null : "no vendor price (supplier never used)"), "Purchase → Vendor prices");
  add("product_margin", "Sale price is above cost", products.filter((p) => p.can_sell), (p) =>
    !(p.sale_price > 0) ? "no sale price" : !(p.cost > 0) ? "no cost" : p.sale_price <= p.cost ? "sale price is not above cost" : null, "Products");
  add("product_views", "Products have all three views (sales, purchasing, inventory)", products, (p) => {
    const miss = [];
    if (!p.view_sales) miss.push("sales");
    if (!p.view_purchase) miss.push("purchasing");
    if (!p.view_inventory) miss.push("inventory");
    return miss.length ? `missing ${miss.join(" + ")} view` : null;
  }, "Products");
  add("product_supplier", "Every purchasable product has a vendor price", products.filter((p) => p.can_purchase), (p) => (p.n_vendors ? null : "sold but no supplier"), "Purchase → Vendor prices");
  add("product_rule", "Stock-tracked products have a reorder rule", products.filter((p) => p.track_inventory && p.can_purchase), (p) => (p.n_rules ? null : "no reorder rule"), "Inventory → Reorder rules");
  // duplicates by normalized name
  const dupCheck = (rows) => {
    const seen = new Map();
    for (const r of rows) { const k = norm(r.name); seen.set(k, (seen.get(k) || 0) + 1); }
    return (r) => (seen.get(norm(r.name)) > 1 ? "duplicate name (same record twice?)" : null);
  };
  add("partner_duplicates", "No duplicate contacts", S.all("SELECT *, 'partner' AS _type FROM partner WHERE active = 1"), dupCheck(S.all("SELECT name FROM partner WHERE active = 1")), "Contacts (archive the duplicate)");
  add("product_duplicates", "No duplicate products", products, dupCheck(products), "Products (archive the duplicate)");

  const total = checks.reduce((s, c) => s + c.total, 0);
  const pass = checks.reduce((s, c) => s + c.pass, 0);
  return { score: total ? Math.round((100 * pass) / total) : 0, total, pass, checks };
}

const cnt = (S, sql, p) => S.val(sql, p) || 0;
const item = (label, ok, detail = "") => ({ label, ok: !!ok, detail });

/** Session checkpoints: automatic "Session N complete" checks. */
export function checkpoints(S) {
  const userCmd = (cmd) => cnt(S, "SELECT COUNT(*) FROM event_log WHERE command = ? AND actor = 'user'", [cmd]);
  const s1 = [
    item("≥ 6 customers", cnt(S, "SELECT COUNT(*) FROM partner WHERE is_customer = 1") >= 6, `${cnt(S, "SELECT COUNT(*) FROM partner WHERE is_customer = 1")}`),
    item("≥ 8 products with a sales view", cnt(S, "SELECT COUNT(*) FROM product WHERE view_sales = 1") >= 8, `${cnt(S, "SELECT COUNT(*) FROM product WHERE view_sales = 1")}`),
    item("≥ 6 opportunities", cnt(S, "SELECT COUNT(*) FROM opportunity") >= 6, `${cnt(S, "SELECT COUNT(*) FROM opportunity")}`),
    item("1 customer created by hand", cnt(S, "SELECT COUNT(*) FROM partner WHERE is_customer = 1 AND source = 'manual'") >= 1),
    item("2 products added by hand", cnt(S, "SELECT COUNT(*) FROM product WHERE source = 'manual'") >= 2, `${cnt(S, "SELECT COUNT(*) FROM product WHERE source = 'manual'")}`),
    item("An opportunity moved in the pipeline", userCmd("moveStage") + userCmd("markWon") >= 1),
    item("An activity scheduled", cnt(S, "SELECT COUNT(*) FROM activity") >= 1),
    item("A quotation created from an opportunity", cnt(S, "SELECT COUNT(*) FROM sale_order WHERE opportunity_id IS NOT NULL") >= 1),
    item("An opportunity lost with a reason", cnt(S, "SELECT COUNT(*) FROM opportunity WHERE status = 'lost' AND lost_reason IS NOT NULL") >= 1),
  ];
  const s2 = [
    item("≥ 4 suppliers", cnt(S, "SELECT COUNT(*) FROM partner WHERE is_vendor = 1") >= 4, `${cnt(S, "SELECT COUNT(*) FROM partner WHERE is_vendor = 1")}`),
    item("Every purchasable product has a vendor price", cnt(S, "SELECT COUNT(*) FROM product p WHERE p.can_purchase = 1 AND p.active = 1 AND NOT EXISTS (SELECT 1 FROM vendor_price v WHERE v.product_id = p.id)") === 0 && cnt(S, "SELECT COUNT(*) FROM product") > 0),
    item("≥ 1 product with two suppliers", cnt(S, "SELECT COUNT(*) FROM (SELECT product_id FROM vendor_price GROUP BY product_id HAVING COUNT(DISTINCT vendor_id) >= 2)") >= 1),
    item("Kraljic scores on every supplier", cnt(S, "SELECT COUNT(*) FROM partner WHERE is_vendor = 1 AND (kraljic_impact IS NULL OR kraljic_risk IS NULL)") === 0 && cnt(S, "SELECT COUNT(*) FROM partner WHERE is_vendor = 1") > 0),
    item("1 alternative supplier price added by hand", cnt(S, "SELECT COUNT(*) FROM event_log WHERE command = 'saveVendorPrice' AND actor = 'user'") >= 1),
    item("An RFQ created", cnt(S, "SELECT COUNT(*) FROM purchase_order") >= 1),
    item("A supplier choice justified in the decision log", cnt(S, "SELECT COUNT(*) FROM decision_log") >= 1),
  ];
  const dq = dataQuality(S);
  const s3 = [
    item("Products have all three views", cnt(S, "SELECT COUNT(*) FROM product WHERE active = 1 AND NOT (view_sales AND view_purchase AND view_inventory)") === 0 && cnt(S, "SELECT COUNT(*) FROM product") > 0),
    item("Starting stock posted (physical inventory applied)", cnt(S, "SELECT COUNT(*) FROM event_log WHERE command = 'applyInventory'") >= 1),
    item("≥ 3 reorder rules", cnt(S, "SELECT COUNT(*) FROM reorder_rule") >= 3, `${cnt(S, "SELECT COUNT(*) FROM reorder_rule")}`),
    item("A reorder rule set or changed by hand", cnt(S, "SELECT COUNT(*) FROM event_log WHERE command = 'saveReorderRule' AND actor = 'user'") >= 1),
    item("Data-quality score ≥ 95", dq.score >= DQ_TARGET, `${dq.score}`),
  ];
  const answered = (set) => cnt(S, "SELECT COUNT(*) FROM sql_answer WHERE set_id = ?", [set]);
  const mid = [
    item("Session 1 (CRM) complete", s1.every((x) => x.ok)),
    item("Session 2 (SRM) complete", s2.every((x) => x.ok)),
    item("Session 3 (ERP set-up) complete", s3.every((x) => x.ok)),
    item(`SQL set A answered (${SQL_SETS.A.questions.length} queries)`, answered("A") >= SQL_SETS.A.questions.length, `${answered("A")}/${SQL_SETS.A.questions.length}`),
  ];
  const o2c = cnt(S, `SELECT COUNT(*) FROM sale_order o WHERE o.state = 'sale'
    AND NOT EXISTS (SELECT 1 FROM sale_line l WHERE l.order_id = o.id AND l.delivered_qty < l.qty)
    AND EXISTS (SELECT 1 FROM invoice i WHERE i.origin_type = 'sale_order' AND i.origin_id = o.id AND i.payment_state = 'paid')`);
  const p2p = cnt(S, `SELECT COUNT(*) FROM purchase_order o WHERE o.state = 'purchase'
    AND EXISTS (SELECT 1 FROM picking k WHERE k.origin_type = 'purchase_order' AND k.origin_id = o.id AND k.state = 'done')
    AND EXISTS (SELECT 1 FROM invoice i WHERE i.origin_type = 'purchase_order' AND i.origin_id = o.id AND i.payment_state = 'paid')`);
  const handO2C = cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('confirmSalesOrder')`) >= 1
    && cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('validateDelivery')`) >= 1
    && cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('customerPayment')`) >= 1;
  const handP2P = cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('confirmPurchaseOrder')`) >= 1
    && cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('validateReceipt')`) >= 1
    && cnt(S, `SELECT COUNT(*) FROM event_log WHERE actor = 'user' AND command IN ('vendorPayment')`) >= 1;
  const challenges = S.all("SELECT * FROM challenge");
  const unanswered = challenges.reduce((s, c) => s + JSON.parse(c.questions_json || "[]").filter((q) => !S.get("SELECT 1 FROM challenge_answer WHERE challenge_id = ? AND question_id = ? AND length(trim(answer)) > 0", [c.id, q.id])).length, 0);
  const chain = verifyChain(S);
  const s4 = [
    item("A complete order-to-cash chain done by hand (order → delivery → invoice → payment)", handO2C && o2c >= 1, `${o2c} complete`),
    item("A complete procure-to-pay chain done by hand (PO → receipt → bill → payment)", handP2P && p2p >= 1, `${p2p} complete`),
    item("A three-way match at 100 %", cnt(S, `SELECT COUNT(*) FROM purchase_order o WHERE o.state = 'purchase' AND NOT EXISTS (SELECT 1 FROM purchase_line l WHERE l.order_id = o.id AND (l.received_qty = 0 OR l.billed_qty <> l.received_qty))
      AND EXISTS (SELECT 1 FROM invoice i WHERE i.origin_type = 'purchase_order' AND i.origin_id = o.id AND i.state = 'posted')`) >= 1),
    item("A shortage replenished (order created from Replenishment)", cnt(S, "SELECT COUNT(*) FROM event_log WHERE command = 'orderReplenishment'") >= 1),
    item("≥ 4 weeks simulated", Number(S.setting("weeks_simulated", "0")) >= 4, S.setting("weeks_simulated", "0")),
    item("≥ 1 incident (challenge) applied and all its questions answered", challenges.length >= 1 && unanswered === 0, `${challenges.length} applied, ${unanswered} unanswered`),
    item("Event log intact (hash chain verified)", chain.ok, chain.ok ? `${chain.total} events` : `broken at event ${chain.brokenAt}`),
  ];
  const final = [
    item("Session 4 (full pipeline) complete", s4.every((x) => x.ok)),
    item(`SQL set B answered (${SQL_SETS.B.questions.length} queries)`, answered("B") >= SQL_SETS.B.questions.length, `${answered("B")}/${SQL_SETS.B.questions.length}`),
    item("≥ 3 decisions justified in the decision log", cnt(S, "SELECT COUNT(*) FROM decision_log") >= 3, `${cnt(S, "SELECT COUNT(*) FROM decision_log")}`),
  ];
  return [
    { id: "s1", title: "Session 1 — CRM", items: s1 },
    { id: "s2", title: "Session 2 — SRM", items: s2 },
    { id: "s3", title: "Session 3 — ERP set-up", items: s3, dq: dq.score },
    { id: "mid", title: "Mid delivery", items: mid },
    { id: "s4", title: "Session 4 — full pipeline", items: s4 },
    { id: "final", title: "Final delivery", items: final },
  ].map((c) => ({ ...c, done: c.items.filter((i) => i.ok).length, complete: c.items.every((i) => i.ok) }));
}

export function addDecision(S, { topic, decision, reason, doc_type = null, doc_id = null }) {
  if (!String(decision || "").trim() || !String(reason || "").trim()) throw new UserError(t("Write the decision and the reason"));
  return S.tx(() => S.insert("decision_log", { date: S.today(), topic, decision: String(decision).trim(), reason: String(reason).trim(), doc_type, doc_id }));
}
