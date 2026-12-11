/* KPIs exactly as in the slides, each with its formula and the numbers
 * used so students can verify them by hand (or in the database tables).
 * Period = from the company start date to the virtual date. */
import { diffDays, mean, stdev, fmtMoney, fmtNum, fmtPct } from "../core/util.js?v=dev";

export function period(S) {
  const from = S.setting("start_date");
  const to = S.today();
  return { from, to, days: Math.max(1, diffDays(from, to)) };
}

const kpi = (key, label, value, unit, formula, numbers, extra = {}) => ({ key, label, value, unit, formula, numbers, ...extra });
const ratio = (a, b) => (b ? a / b : null);

/** Working capital: DIO, DSO, DPO, cash-to-cash cycle, inventory turnover. */
export function workingCapital(S) {
  const p = period(S);
  const cogs = S.val(`SELECT COALESCE(SUM(il.qty * il.cost), 0) FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id
    WHERE i.type = 'out' AND i.state = 'posted' AND i.invoice_date BETWEEN ? AND ?`, [p.from, p.to]) || 0;
  const revenue = S.val(`SELECT COALESCE(SUM(amount_total), 0) FROM invoice WHERE type = 'out' AND state = 'posted' AND invoice_date BETWEEN ? AND ?`, [p.from, p.to]) || 0;
  const purchases = S.val(`SELECT COALESCE(SUM(amount_total), 0) FROM invoice WHERE type = 'in' AND state = 'posted' AND invoice_date BETWEEN ? AND ?`, [p.from, p.to]) || 0;
  const ar = S.val(`SELECT COALESCE(SUM(amount_total - amount_paid), 0) FROM invoice WHERE type = 'out' AND state = 'posted'`) || 0;
  const ap = S.val(`SELECT COALESCE(SUM(amount_total - amount_paid), 0) FROM invoice WHERE type = 'in' AND state = 'posted'`) || 0;
  const snap = S.get(`SELECT AVG(v) AS avg_value, COUNT(*) AS n FROM (SELECT date, SUM(value) AS v FROM stock_snapshot WHERE date BETWEEN ? AND ? GROUP BY date)`, [p.from, p.to]);
  const current = S.val(`SELECT COALESCE(SUM(ROUND(q.on_hand * p.cost)), 0) FROM stock_quant q JOIN product p ON p.id = q.product_id WHERE p.track_inventory = 1`) || 0;
  const avgInv = snap && snap.n ? snap.avg_value : current;
  const dio = cogs ? (avgInv / cogs) * p.days : null;
  const dso = revenue ? (ar / revenue) * p.days : null;
  const dpo = purchases ? (ap / purchases) * p.days : null;
  const c2c = dio !== null && dso !== null && dpo !== null ? dio + dso - dpo : null;
  const turnover = avgInv ? cogs / avgInv : null;
  const n = (k, v) => [k, v];
  return {
    period: p,
    raw: { cogs, revenue, purchases, ar, ap, avg_inventory: avgInv, current_inventory: current, snapshot_days: snap?.n || 0 },
    list: [
      kpi("dio", "DIO (days inventory outstanding)", dio, "days", "DIO = average inventory value ÷ COGS × days in period",
        [n("Average inventory value (daily snapshots)", fmtMoney(avgInv)), n("COGS (cost of invoiced goods)", fmtMoney(cogs)), n("Days in period", p.days)]),
      kpi("dso", "DSO (days sales outstanding)", dso, "days", "DSO = accounts receivable ÷ revenue × days in period",
        [n("Accounts receivable (unpaid customer invoices, incl. IVA)", fmtMoney(ar)), n("Revenue (posted customer invoices, incl. IVA)", fmtMoney(revenue)), n("Days in period", p.days)]),
      kpi("dpo", "DPO (days payables outstanding)", dpo, "days", "DPO = accounts payable ÷ purchases × days in period",
        [n("Accounts payable (unpaid vendor bills, incl. IVA)", fmtMoney(ap)), n("Purchases (posted vendor bills, incl. IVA)", fmtMoney(purchases)), n("Days in period", p.days)]),
      kpi("c2c", "Cash-to-cash cycle", c2c, "days", "C2C = DIO + DSO − DPO",
        [n("DIO", fmtNum(dio, 1)), n("DSO", fmtNum(dso, 1)), n("DPO", fmtNum(dpo, 1))]),
      kpi("turnover", "Inventory turnover", turnover, "x", "Turnover = COGS ÷ average inventory value (in the period)",
        [n("COGS", fmtMoney(cogs)), n("Average inventory value", fmtMoney(avgInv))]),
    ],
  };
}

/** OTIF: orders due (commitment date passed) delivered on time AND in full. */
export function otif(S) {
  const today = S.today();
  const orders = S.all(`SELECT o.id, o.number, o.commitment_date FROM sale_order o WHERE o.state = 'sale' AND o.commitment_date <= ?`, [today]);
  let onTime = 0, inFull = 0, both = 0;
  const detail = [];
  for (const o of orders) {
    const ordered = S.val(`SELECT COALESCE(SUM(l.qty), 0) FROM sale_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ? AND p.track_inventory = 1`, [o.id]) || 0;
    const byCommit = S.val(`SELECT COALESCE(SUM(m.done_qty), 0) FROM move m JOIN picking k ON k.id = m.picking_id
      WHERE k.origin_type = 'sale_order' AND k.origin_id = ? AND k.type = 'out' AND k.state = 'done' AND k.done_date <= ?`, [o.id, o.commitment_date]) || 0;
    const total = S.val(`SELECT COALESCE(SUM(m.done_qty), 0) FROM move m JOIN picking k ON k.id = m.picking_id
      WHERE k.origin_type = 'sale_order' AND k.origin_id = ? AND k.type = 'out' AND k.state = 'done'`, [o.id]) || 0;
    const firstDone = S.val(`SELECT MIN(done_date) FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND type = 'out' AND state = 'done'`, [o.id]);
    const isOnTime = !!firstDone && firstDone <= o.commitment_date;
    const isInFull = total >= ordered;
    const isOtif = byCommit >= ordered;
    onTime += isOnTime ? 1 : 0;
    inFull += isInFull ? 1 : 0;
    both += isOtif ? 1 : 0;
    detail.push({ number: o.number, commitment_date: o.commitment_date, ordered, delivered_by_commitment: byCommit, otif: isOtif });
  }
  const N = orders.length;
  return {
    detail,
    list: [
      kpi("otif", "OTIF (on time in full)", ratio(both, N), "%", "OTIF = orders fully delivered by their commitment date ÷ orders due",
        [["Orders due (commitment date ≤ today)", N], ["Delivered in full by the commitment date", both]]),
      kpi("on_time_delivery", "On-time delivery", ratio(onTime, N), "%", "On time = orders whose first delivery left by the commitment date ÷ orders due", [["Orders due", N], ["First delivery on time", onTime]]),
      kpi("in_full", "In full", ratio(inFull, N), "%", "In full = orders with all quantities delivered ÷ orders due", [["Orders due", N], ["Delivered in full (any date)", inFull]]),
    ],
  };
}

/** Supplier scorecard: on-time %, defect rate, lead time (avg, variability), price variance, spend, quality score. */
export function supplierScorecard(S) {
  const vendors = S.all("SELECT * FROM partner WHERE is_vendor = 1 ORDER BY code");
  return vendors.map((v) => {
    const receipts = S.all(`SELECT k.*, o.confirmed_at FROM picking k JOIN purchase_order o ON o.id = k.origin_id AND k.origin_type = 'purchase_order'
      WHERE k.type = 'in' AND k.state = 'done' AND k.partner_id = ?`, [v.id]);
    const onTime = receipts.filter((k) => k.done_date <= k.scheduled_date).length;
    const q = S.get(`SELECT COALESCE(SUM(m.done_qty), 0) AS done, COALESCE(SUM(m.rejected_qty), 0) AS rej FROM move m JOIN picking k ON k.id = m.picking_id
      WHERE k.type = 'in' AND k.state = 'done' AND k.partner_id = ?`, [v.id]);
    const leads = receipts.filter((k) => !k.backorder_of).map((k) => diffDays(k.confirmed_at, k.done_date));
    const pv = S.get(`SELECT COALESCE(SUM((l.unit_price - l.list_price) * l.qty), 0) AS diff, COALESCE(SUM(l.list_price * l.qty), 0) AS base
      FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id WHERE o.vendor_id = ? AND o.state = 'purchase' AND l.list_price IS NOT NULL`, [v.id]);
    const spend = S.val(`SELECT COALESCE(SUM(amount_untaxed), 0) FROM invoice WHERE type = 'in' AND state = 'posted' AND partner_id = ?`, [v.id]) || 0;
    const planned = S.val(`SELECT COALESCE(SUM(l.qty * l.unit_price), 0) FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id WHERE o.vendor_id = ? AND o.state <> 'cancel'`, [v.id]) || 0;
    const onTimePct = receipts.length ? onTime / receipts.length : null;
    const defect = q.done ? q.rej / q.done : null;
    const score = onTimePct === null ? null : 100 * (0.6 * onTimePct + 0.4 * (1 - (defect || 0)));
    return {
      id: v.id, code: v.code, name: v.name, kraljic_impact: v.kraljic_impact, kraljic_risk: v.kraljic_risk, quadrant: kraljicQuadrant(v),
      receipts: receipts.length, on_time: onTime, on_time_pct: onTimePct,
      received_units: q.done, rejected_units: q.rej, defect_rate: defect,
      avg_lead_time: leads.length ? mean(leads) : null, lead_time_sd: leads.length ? stdev(leads) : null,
      price_variance: pv.base ? pv.diff / pv.base : null, spend, planned_spend: planned, quality_score: score,
    };
  });
}
export const SCORECARD_FORMULAS = {
  on_time_pct: "On-time % = receipts done by the PO expected date ÷ receipts done",
  defect_rate: "Defect rate = units rejected at goods receipt ÷ units received",
  avg_lead_time: "Lead time = receipt date − PO confirmation date (first receipt of each PO); variability = standard deviation",
  price_variance: "Price variance = Σ (PO price − pricelist price) × qty ÷ Σ pricelist price × qty",
  spend: "Spend = Σ untaxed amount of posted vendor bills",
  quality_score: "Score = 100 × (0.6 × on-time % + 0.4 × (1 − defect rate))",
};

export function kraljicQuadrant(v) {
  if (!v.kraljic_impact || !v.kraljic_risk) return null;
  const hiImpact = v.kraljic_impact >= 3, hiRisk = v.kraljic_risk >= 3;
  return hiImpact && hiRisk ? "strategic" : hiImpact ? "leverage" : hiRisk ? "bottleneck" : "non_critical";
}
export const KRALJIC = {
  strategic: { label: "Strategic", advice: "Partnership, long-term contracts, joint planning" },
  leverage: { label: "Leverage", advice: "Use buying power: tenders, negotiate price" },
  bottleneck: { label: "Bottleneck", advice: "Secure supply: safety stock, find alternatives" },
  non_critical: { label: "Non-critical", advice: "Simplify: catalogues, automation, low effort" },
};

export function supplierTotals(S) {
  const rows = supplierScorecard(S);
  const rec = rows.reduce((s, r) => s + r.receipts, 0);
  const ot = rows.reduce((s, r) => s + r.on_time, 0);
  const done = rows.reduce((s, r) => s + r.received_units, 0);
  const rej = rows.reduce((s, r) => s + r.rejected_units, 0);
  const leads = S.all(`SELECT k.done_date, o.confirmed_at FROM picking k JOIN purchase_order o ON o.id = k.origin_id AND k.origin_type = 'purchase_order'
    WHERE k.type = 'in' AND k.state = 'done' AND k.backorder_of IS NULL`).map((r) => diffDays(r.confirmed_at, r.done_date));
  const pv = S.get(`SELECT COALESCE(SUM((l.unit_price - l.list_price) * l.qty), 0) AS diff, COALESCE(SUM(l.list_price * l.qty), 0) AS base
    FROM purchase_line l JOIN purchase_order o ON o.id = l.order_id WHERE o.state = 'purchase' AND l.list_price IS NOT NULL`);
  return {
    rows,
    list: [
      kpi("supplier_on_time", "Supplier on-time %", ratio(ot, rec), "%", SCORECARD_FORMULAS.on_time_pct, [["Receipts done", rec], ["On time", ot]]),
      kpi("defect_rate", "Defect rate", ratio(rej, done), "%", SCORECARD_FORMULAS.defect_rate, [["Units received", done], ["Units rejected", rej]]),
      kpi("avg_lead_time", "Average lead time", leads.length ? mean(leads) : null, "days", SCORECARD_FORMULAS.avg_lead_time, [["Receipts", leads.length], ["Standard deviation", fmtNum(leads.length ? stdev(leads) : null, 1)]]),
      kpi("price_variance", "Purchase price variance", pv.base ? pv.diff / pv.base : null, "%", SCORECARD_FORMULAS.price_variance, [["Σ (PO − pricelist) × qty", fmtMoney(pv.diff)], ["Σ pricelist × qty", fmtMoney(pv.base)]]),
    ],
  };
}

/** CRM: pipeline, win rate, churn, CLV, NPS. */
export function crmKpis(S) {
  const p = period(S);
  const pipe = S.get(`SELECT COUNT(*) AS n, COALESCE(SUM(expected_revenue), 0) AS rev, COALESCE(SUM(expected_revenue * probability / 100.0), 0) AS weighted FROM opportunity WHERE status = 'open'`);
  const won = S.val("SELECT COUNT(*) FROM opportunity WHERE status = 'won'") || 0;
  const lost = S.val("SELECT COUNT(*) FROM opportunity WHERE status = 'lost'") || 0;
  const lc = S.get(`SELECT SUM(lifecycle_stage = 'active') AS active, SUM(lifecycle_stage = 'at_risk') AS at_risk, SUM(lifecycle_stage = 'lost') AS lost, SUM(lifecycle_stage = 'prospect') AS prospect FROM partner WHERE is_customer = 1`);
  const everActive = (lc.active || 0) + (lc.at_risk || 0) + (lc.lost || 0);
  const m = S.get(`SELECT COALESCE(SUM(il.qty * il.unit_price), 0) AS rev, COALESCE(SUM(il.qty * il.cost), 0) AS cogs, COUNT(DISTINCT i.partner_id) AS buyers
    FROM invoice_line il JOIN invoice i ON i.id = il.invoice_id WHERE i.type = 'out' AND i.state = 'posted'`);
  const margin = m.rev - m.cogs;
  const years = Number(S.setting("clv_years", "3"));
  const annualPerCustomer = m.buyers ? (margin / m.buyers) * (365 / p.days) : null;
  const clv = annualPerCustomer === null ? null : annualPerCustomer * years;
  const nps = S.get(`SELECT COUNT(*) AS n, SUM(score >= 9) AS promoters, SUM(score <= 6) AS detractors FROM nps_response`);
  const npsVal = nps.n ? ((nps.promoters - nps.detractors) / nps.n) * 100 : null;
  return {
    list: [
      kpi("pipeline", "Open pipeline", pipe.rev, "money", "Σ expected revenue of open opportunities", [["Open opportunities", pipe.n], ["Weighted by probability", fmtMoney(pipe.weighted)]]),
      kpi("win_rate", "Win rate", ratio(won, won + lost), "%", "Win rate = won ÷ (won + lost) opportunities", [["Won", won], ["Lost", lost]]),
      kpi("churn", "Churn rate", ratio(lc.lost || 0, everActive), "%", "Churn = lost customers ÷ customers that ever bought (active + at risk + lost)", [["Lost", lc.lost || 0], ["Active", lc.active || 0], ["At risk", lc.at_risk || 0]]),
      kpi("clv", "Customer lifetime value", clv, "money", "CLV = (margin ÷ buying customers) × (365 ÷ days in period) × expected lifetime in years",
        [["Margin on posted invoices (revenue − COGS, untaxed)", fmtMoney(margin)], ["Buying customers", m.buyers], ["Days in period", p.days], ["Expected lifetime (years, Settings)", years]]),
      kpi("nps", "Net Promoter Score", npsVal, "score", "NPS = % promoters (9–10) − % detractors (0–6)", [["Responses", nps.n], ["Promoters", nps.promoters || 0], ["Detractors", nps.detractors || 0]]),
    ],
  };
}

/** Everything for the KPI panel. */
export function allKpis(S) {
  const wc = workingCapital(S), o = otif(S), sup = supplierTotals(S), crm = crmKpis(S);
  return { period: wc.period, raw: wc.raw, groups: [
    { id: "wc", title: "Working capital", list: wc.list },
    { id: "service", title: "Customer service", list: o.list },
    { id: "supplier", title: "Suppliers (SRM)", list: sup.list },
    { id: "crm", title: "Customers (CRM)", list: crm.list },
  ], scorecard: sup.rows, otif: o.detail };
}

export function fmtKpi(k) {
  if (k.value === null || k.value === undefined || Number.isNaN(k.value)) return "—";
  switch (k.unit) {
    case "%": return fmtPct(k.value);
    case "days": return `${fmtNum(k.value, 1)} d`;
    case "x": return `${fmtNum(k.value, 2)}×`;
    case "money": return fmtMoney(k.value, { decimals: 0 });
    case "score": return fmtNum(k.value, 0);
    default: return fmtNum(k.value, 2);
  }
}

/** Home dashboard counters. */
export function homeCounters(S) {
  const today = S.today();
  return {
    pipeline: S.get("SELECT COUNT(*) AS n, COALESCE(SUM(expected_revenue),0) AS v FROM opportunity WHERE status = 'open'"),
    quotations: S.val("SELECT COUNT(*) FROM sale_order WHERE state IN ('quotation','sent')"),
    to_deliver: S.val("SELECT COUNT(*) FROM picking WHERE type = 'out' AND state IN ('waiting','ready')"),
    late_deliveries: S.val("SELECT COUNT(*) FROM picking WHERE type = 'out' AND state IN ('waiting','ready') AND scheduled_date < ?", [today]),
    stockouts: S.val(`SELECT COUNT(*) FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id WHERE p.track_inventory = 1 AND p.active = 1 AND COALESCE(q.on_hand,0) <= 0`),
    replenish: null,
    rfqs: S.val("SELECT COUNT(*) FROM purchase_order WHERE state IN ('rfq','sent')"),
    receipts_arrived: S.val("SELECT COUNT(*) FROM picking WHERE type = 'in' AND state = 'ready' AND COALESCE(arrival_date, scheduled_date) <= ?", [today]),
    receipts_open: S.val("SELECT COUNT(*) FROM picking WHERE type = 'in' AND state = 'ready'"),
    unpaid_invoices: S.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount_total - amount_paid),0) AS v FROM invoice WHERE type = 'out' AND state = 'posted' AND payment_state <> 'paid'"),
    overdue_invoices: S.val("SELECT COUNT(*) FROM invoice WHERE type = 'out' AND state = 'posted' AND payment_state <> 'paid' AND due_date < ?", [today]),
    bills_to_pay: S.get("SELECT COUNT(*) AS n, COALESCE(SUM(amount_total - amount_paid),0) AS v FROM invoice WHERE type = 'in' AND state = 'posted' AND payment_state <> 'paid'"),
    drafts: S.val("SELECT COUNT(*) FROM invoice WHERE state = 'draft'"),
  };
}
