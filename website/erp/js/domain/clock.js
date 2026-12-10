/* Virtual clock, scenario events and the demand simulator.
 * "Advance" moves the company date; scheduled events (vendor delays, price
 * changes, new opportunities…) fire on their date. "Simulate N weeks"
 * also generates customer orders from each customer's demand profile and
 * can run the routine steps automatically so students get enough data
 * for meaningful KPIs in one class. Everything is seeded: the same
 * company file always simulates the same way. */
import { UserError, addDays, diffDays, rngFrom, toCents } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, withActor, activeModifiers } from "./core.js?v=dev";
import { takeSnapshot, validatePicking } from "./inventory.js?v=dev";
import { createQuotation, confirmSalesOrder, orderDetail } from "./sales.js?v=dev";
import { confirmPurchaseOrder } from "./purchase.js?v=dev";
import { runAutoRules } from "./replenishment.js?v=dev";
import { createCustomerInvoice, createVendorBill, postInvoice, registerPayment, billCheck } from "./invoicing.js?v=dev";
import { createOpportunity } from "./crm.js?v=dev";

export const SIM_DEFAULTS = {
  demand: true, auto_confirm: true, auto_deliver: true, auto_replenish: true, auto_confirm_po: true,
  auto_receive: true, auto_bill: true, auto_invoice: true, auto_collect: true, auto_pay: true,
};

export function scheduleEvent(S, { on_date, type, data = {}, source = "scenario" }) {
  return S.insert("scheduled_event", { on_date, type, data_json: JSON.stringify(data), source, done: 0 });
}

/** Fire one scenario / challenge event. */
export function fireEvent(S, ev) {
  const d = JSON.parse(ev.data_json || "{}");
  const today = S.today();
  let msg = "";
  withActor(S, "scenario", () => {
    switch (ev.type) {
      case "vendor_delay": {
        const v = S.get("SELECT * FROM partner WHERE id = ?", [d.vendor_id]);
        const open = S.all("SELECT * FROM picking WHERE type = 'in' AND partner_id = ? AND state NOT IN ('done','cancel')", [d.vendor_id]);
        for (const k of open) S.update("picking", k.id, { arrival_date: addDays(k.arrival_date || k.scheduled_date, d.days) });
        msg = `${v?.name || "Vendor"} announces a delay of ${d.days} days (${open.length} open receipt(s) moved)${d.until ? `; new orders also delayed until ${d.until}` : ""}`;
        break;
      }
      case "price_change": {
        const rows = S.all("SELECT * FROM vendor_price WHERE vendor_id = ?" + (d.product_id ? " AND product_id = ?" : ""), d.product_id ? [d.vendor_id, d.product_id] : [d.vendor_id]);
        for (const r of rows) S.update("vendor_price", r.id, { price: d.price ? d.price : Math.round(r.price * (1 + (d.pct || 0) / 100)) });
        const v = S.get("SELECT name FROM partner WHERE id = ?", [d.vendor_id]);
        msg = `${v?.name || "Vendor"} changes its prices ${d.pct ? `${d.pct > 0 ? "+" : ""}${d.pct}%` : `to ${(d.price / 100).toFixed(2)}`} (${rows.length} price line(s))`;
        break;
      }
      case "cost_change": {
        const p = S.get("SELECT * FROM product WHERE id = ?", [d.product_id]);
        if (p) S.update("product", p.id, { cost: Math.round(p.cost * (1 + d.pct / 100)) });
        msg = `Standard cost of ${p?.code} changes ${d.pct > 0 ? "+" : ""}${d.pct}%`;
        break;
      }
      case "new_opportunity": {
        createOpportunity(S, { partner_id: d.partner_id, name: d.name, expected_revenue: d.revenue || 0, source: "scenario" });
        msg = `New opportunity arrives: ${d.name}`;
        break;
      }
      case "churn": {
        const p = S.get("SELECT * FROM partner WHERE id = ?", [d.partner_id]);
        S.update("partner", d.partner_id, { lifecycle_stage: "lost" });
        S.run("UPDATE opportunity SET status = 'lost', lost_reason = 'Customer churned', probability = 0, closed_at = ? WHERE partner_id = ? AND status = 'open'", [today, d.partner_id]);
        msg = `${p?.name} stops buying from you (churn)${d.reason ? `: ${d.reason}` : ""}`;
        break;
      }
      case "stock_discrepancy": {
        const p = S.get("SELECT p.*, COALESCE(q.on_hand,0) AS on_hand FROM product p LEFT JOIN stock_quant q ON q.product_id = p.id WHERE p.id = ?", [d.product_id]);
        const counted = Math.max(0, p.on_hand + d.delta);
        S.run("INSERT INTO stock_quant(product_id, on_hand, counted) VALUES (?, 0, ?) ON CONFLICT(product_id) DO UPDATE SET counted = excluded.counted", [p.id, counted]);
        msg = `Cycle count of ${p.code}: the shelf has ${counted} units, the system says ${p.on_hand}. Review the count in Inventory → Physical inventory.`;
        break;
      }
      case "demand_change":
        msg = `Demand ${d.factor > 1 ? "surge" : "drop"}: ×${d.factor}${d.product_id ? ` on ${S.val("SELECT code FROM product WHERE id = ?", [d.product_id])}` : ""}${d.partner_id ? ` from ${S.val("SELECT name FROM partner WHERE id = ?", [d.partner_id])}` : ""} until ${d.until}`;
        break;
      case "late_payment":
        msg = `${S.val("SELECT name FROM partner WHERE id = ?", [d.partner_id])} will pay ${d.extra_days} days later than usual until ${d.until}`;
        break;
      case "bill_error":
        msg = `Warning from accounts payable: ${S.val("SELECT name FROM partner WHERE id = ?", [d.vendor_id])} has invoicing problems — check its next bill`;
        break;
      default:
        msg = d.text || `Event ${ev.type}`;
    }
    S.update("scheduled_event", ev.id, { done: 1 });
    logEvent(S, { command: "scenarioEvent", doc_type: null, doc_id: null, message: msg, payload: { type: ev.type, ...d }, tables: { write: ["scheduled_event"] } });
  });
  return msg;
}

/** Move the clock n days. opts: simulation options (null = only events and snapshots). */
export function advanceDays(S, n = 1, opts = null) {
  if (!(n >= 1)) throw new UserError(t("Advance at least one day"));
  const fired = [];
  S.batch(() => {
    for (let i = 0; i < n; i++) {
      S.tx(() => {
        const prev = S.today();
        const today = addDays(prev, 1);
        S.setSetting("virtual_date", today);
        for (const ev of S.all("SELECT * FROM scheduled_event WHERE done = 0 AND on_date <= ? ORDER BY on_date, id", [today])) fired.push(fireEvent(S, ev));
        if (opts) withActor(S, "simulation", () => simulateDay(S, { ...SIM_DEFAULTS, ...opts }));
        takeSnapshot(S, today);
      });
    }
    S.tx(() => logEvent(S, { command: opts ? "simulate" : "advanceClock", message: `Clock advanced ${n} day(s) to ${S.today()}${opts ? " (simulation on)" : ""}`, tables: { write: ["settings", "stock_snapshot"] } }));
  });
  return fired;
}

/** Simulate n weeks with the routine steps automated (options can switch steps off). */
export function simulateWeeks(S, weeks, opts = {}) {
  if (!(weeks >= 1 && weeks <= 26)) throw new UserError(t("Simulate between 1 and 26 weeks"));
  const fired = advanceDays(S, weeks * 7, { ...SIM_DEFAULTS, ...opts });
  S.tx(() => {
    S.setSetting("weeks_simulated", Number(S.setting("weeks_simulated", "0")) + weeks);
    S.setSetting("phase", "operations"); // master data is no longer re-imported once the company runs
  });
  return fired;
}

function weightedPick(rng, items) {
  const total = items.reduce((s, x) => s + x.w, 0);
  let r = rng.random() * total;
  for (const x of items) { r -= x.w; if (r <= 0) return x; }
  return items[items.length - 1];
}

/** One simulated day. Each step is its own savepoint: a failing step never blocks the others. */
export function simulateDay(S, o) {
  const today = S.today();
  const seed = S.setting("seed", "");
  const start = S.setting("start_date", today);
  const safe = (fn) => { try { S.tx(fn); } catch (e) { if (!(e instanceof UserError)) throw e; } };

  // 1. customer demand (each customer orders once a week on "its" weekday)
  if (o.demand) {
    const products = S.all("SELECT id, code, sale_price, demand_weight FROM product WHERE active = 1 AND can_sell = 1 AND demand_weight > 0");
    const customers = S.all("SELECT * FROM partner WHERE is_customer = 1 AND active = 1 AND COALESCE(lifecycle_stage,'active') <> 'lost' AND COALESCE(demand_avg_week, 0) > 0");
    const dayIdx = diffDays(start, today);
    for (const c of customers) {
      const offset = rngFrom(`${seed}|weekday|${c.code}`).int(0, 6);
      if (((dayIdx % 7) + 7) % 7 !== offset || !products.length) continue;
      const rng = rngFrom(`${seed}|demand|${today}|${c.code}`);
      let factor = 1;
      const prodFactor = {};
      for (const m of activeModifiers(S, "demand_change")) {
        if (m.data.partner_id && m.data.partner_id !== c.id) continue;
        if (m.data.product_id) prodFactor[m.data.product_id] = (prodFactor[m.data.product_id] || 1) * m.data.factor;
        else factor *= m.data.factor;
      }
      const avg = c.demand_avg_week * factor;
      let units = Math.round(rng.normal(avg, (c.demand_cv ?? 0.3) * avg));
      if (units <= 0) continue;
      const nLines = Math.min(products.length, rng.int(1, 3));
      const pool = products.map((p) => ({ p, w: p.demand_weight * (prodFactor[p.id] || 1) }));
      const lines = [];
      for (let i = 0; i < nLines && units > 0; i++) {
        const pick = weightedPick(rng, pool.filter((x) => !lines.some((l) => l.product_id === x.p.id)));
        if (!pick) break;
        const q = i === nLines - 1 ? units : Math.max(1, Math.round(units * rng.uniform(0.3, 0.7)));
        units -= q;
        const extra = prodFactor[pick.p.id] && prodFactor[pick.p.id] > 1 ? Math.round(q * (prodFactor[pick.p.id] - 1)) : 0;
        lines.push({ product_id: pick.p.id, qty: q + extra });
      }
      safe(() => {
        const id = createQuotation(S, { partner_id: c.id, lines, origin: "simulation" });
        if (o.auto_confirm) confirmSalesOrder(S, id, { markWon: false });
      });
    }
  }
  // 2. receipts whose truck has arrived (quality inspection rejects some units)
  if (o.auto_receive) {
    for (const k of S.all(`SELECT k.*, p.defect_rate FROM picking k JOIN partner p ON p.id = k.partner_id
      WHERE k.type = 'in' AND k.state = 'ready' AND COALESCE(k.arrival_date, k.scheduled_date) <= ? ORDER BY k.id`, [today])) {
      const rng = rngFrom(`${seed}|quality|${k.number}`);
      const rejected = {};
      for (const m of S.all("SELECT * FROM move WHERE picking_id = ? AND state = 'open'", [k.id])) {
        let bad = 0;
        for (let u = 0; u < m.demand_qty; u++) if (rng.chance(k.defect_rate || 0)) bad++;
        rejected[m.id] = bad;
      }
      safe(() => validatePicking(S, k.id, { rejected, backorder: false }));
    }
  }
  // 3. deliveries with reserved stock (backorder for the rest)
  if (o.auto_deliver) {
    for (const k of S.all("SELECT id FROM picking WHERE type = 'out' AND state = 'ready' ORDER BY scheduled_date, id")) safe(() => validatePicking(S, k.id, { backorder: true }));
  }
  // 4. replenishment with every rule (and confirm the RFQs it creates)
  if (o.auto_replenish) {
    safe(() => runAutoRules(S, { all: true }));
    if (o.auto_confirm_po) {
      for (const po of S.all("SELECT id FROM purchase_order WHERE state IN ('rfq','sent') AND origin IN ('auto-replenishment','replenishment','simulation') ORDER BY id")) safe(() => confirmPurchaseOrder(S, po.id));
    }
  }
  // 5. vendor bills for received goods
  if (o.auto_bill) {
    for (const po of S.all("SELECT DISTINCT order_id AS id FROM purchase_line WHERE received_qty > billed_qty")) {
      safe(() => { const b = createVendorBill(S, po.id); postInvoice(S, b); });
    }
  }
  // 6. customer invoices for delivered goods
  if (o.auto_invoice) {
    for (const so of S.all("SELECT DISTINCT l.order_id AS id FROM sale_line l JOIN sale_order o ON o.id = l.order_id WHERE o.state = 'sale' AND l.delivered_qty > l.invoiced_qty")) {
      safe(() => { const inv = createCustomerInvoice(S, so.id); postInvoice(S, inv); });
    }
  }
  // 7. customers pay after their usual delay (+ late-payment incidents)
  if (o.auto_collect) {
    for (const inv of S.all(`SELECT i.*, p.payment_delay_days FROM invoice i JOIN partner p ON p.id = i.partner_id
      WHERE i.type = 'out' AND i.state = 'posted' AND i.payment_state <> 'paid'`)) {
      let delay = inv.payment_delay_days ?? diffDays(inv.invoice_date, inv.due_date);
      for (const m of activeModifiers(S, "late_payment")) if (m.data.partner_id === inv.partner_id) delay += m.data.extra_days || 0;
      if (diffDays(inv.invoice_date, today) >= delay) safe(() => registerPayment(S, inv.id));
    }
  }
  // 8. pay vendor bills on their due date (bills failing the three-way match wait for a human)
  if (o.auto_pay) {
    for (const inv of S.all("SELECT * FROM invoice WHERE type = 'in' AND state = 'posted' AND payment_state <> 'paid' AND due_date <= ?", [today])) {
      if (billCheck(S, inv.id).ok) safe(() => registerPayment(S, inv.id));
    }
  }
  // 9. the pipeline moves: deals past their closing date are decided (won with the stage's
  //    probability), and new leads arrive. Deals the student created or touched stay theirs.
  if (o.demand) {
    const lostReasons = ["Price too high", "Chose a competitor", "Budget postponed", "Delivery time too long"];
    for (const op of S.all(`SELECT o.*, s.probability AS stage_prob FROM opportunity o JOIN crm_stage s ON s.id = o.stage_id
        WHERE o.status = 'open' AND o.source <> 'manual' AND o.expected_close IS NOT NULL AND o.expected_close <= ?
        AND NOT EXISTS (SELECT 1 FROM event_log e WHERE e.doc_type = 'opportunity' AND e.doc_id = o.id AND e.actor = 'user')`, [addDays(today, -7)])) {
      const rng = rngFrom(`${seed}|deal|${op.id}`);
      const won = rng.chance(Math.max(0.15, op.stage_prob / 100 + 0.15));
      const wonStage = S.val("SELECT id FROM crm_stage WHERE is_won = 1 ORDER BY sequence LIMIT 1");
      S.update("opportunity", op.id, won ? { status: "won", probability: 100, stage_id: wonStage, closed_at: today } : { status: "lost", probability: 0, lost_reason: rng.pick(lostReasons), closed_at: today });
      logEvent(S, { command: won ? "markWon" : "markLost", doc_type: "opportunity", doc_id: op.id, doc_number: op.name, message: `Opportunity "${op.name}" ${won ? "won" : "lost"} (decided by the customer)`, tables: { write: ["opportunity"] } });
    }
    if (diffDays(start, today) % 7 === 3) {
      const rng = rngFrom(`${seed}|lead|${today}`);
      const custs = S.all("SELECT id, name FROM partner WHERE is_customer = 1 AND active = 1 AND COALESCE(lifecycle_stage,'') <> 'lost'");
      const prods = S.all("SELECT name, sale_price FROM product WHERE can_sell = 1 AND active = 1");
      if (custs.length && prods.length && rng.chance(0.7)) {
        const c = rng.pick(custs), p = rng.pick(prods), q = rng.int(3, 15);
        safe(() => withActor(S, "simulation", () => createOpportunity(S, { partner_id: c.id, name: `${q} × ${p.name}`, expected_revenue: Math.round(q * p.sale_price / 1000) * 1000, expected_close: addDays(today, rng.int(10, 35)), source: "simulation" })));
      }
    }
  }
  // 10. customers who stopped ordering become "at risk"
  for (const c of S.all(`SELECT p.id, p.name, MAX(o.order_date) AS last FROM partner p LEFT JOIN sale_order o ON o.partner_id = p.id AND o.state = 'sale'
      WHERE p.is_customer = 1 AND p.lifecycle_stage = 'active' GROUP BY p.id`)) {
    if (c.last && diffDays(c.last, today) > 42) {
      S.update("partner", c.id, { lifecycle_stage: "at_risk" });
      logEvent(S, { command: "setLifecycle", doc_type: "partner", doc_id: c.id, message: `${c.name} has not ordered for 6 weeks: lifecycle → at risk`, tables: { write: ["partner"] } });
    }
  }
}

export { orderDetail, toCents };
