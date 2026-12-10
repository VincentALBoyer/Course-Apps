/* Replenishment: (s, S) min/max reorder rules.
 * For each rule: if forecast (+ quantities already on RFQs) < min,
 * To order = max − (forecast + on RFQs). Order = add to the vendor's open
 * RFQ (cheapest valid vendor), Automate = do it automatically, Snooze =
 * hide the line for some days. */
import { UserError, addDays } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, link, must } from "./core.js?v=dev";
import { onHand, forecastQty, rfqQty, incomingQty, outgoingQty } from "./inventory.js?v=dev";
import { chooseVendor, findOpenRFQ, createRFQ, addPurchaseLine } from "./purchase.js?v=dev";
import { onForecastChange } from "./hooks.js?v=dev";

/** One line per reorder rule. showAll: include rules that need nothing / snoozed. */
export function replenishmentList(S, { showAll = false } = {}) {
  const today = S.today();
  const rules = S.all(`SELECT r.*, p.code, p.name, p.uom, p.cost FROM reorder_rule r JOIN product p ON p.id = r.product_id WHERE p.active = 1 ORDER BY p.code`);
  const out = [];
  for (const r of rules) {
    const on_hand = onHand(S, r.product_id);
    const incoming = incomingQty(S, r.product_id);
    const outgoing = outgoingQty(S, r.product_id);
    const forecast = on_hand + incoming - outgoing;
    const in_rfq = rfqQty(S, r.product_id);
    const position = forecast + in_rfq;
    const to_order = position < r.min_qty ? r.max_qty - position : 0;
    const snoozed = r.snoozed_until && r.snoozed_until > today;
    const choice = to_order > 0 ? chooseVendor(S, r.product_id, to_order) : null;
    const row = { ...r, on_hand, incoming, outgoing, forecast, in_rfq, to_order, snoozed: !!snoozed, vendor: choice ? choice.vp.vendor_name : null, vendor_id: choice ? choice.vp.vendor_id : null, order_qty: choice ? choice.qty : to_order };
    if (showAll || (to_order > 0 && !snoozed)) out.push(row);
  }
  return out;
}

/** "Order once": put the quantity on the chosen vendor's open RFQ. */
export function orderReplenishment(S, ruleId, { qty = null, auto = false } = {}) {
  return S.tx(() => {
    const line = replenishmentList(S, { showAll: true }).find((r) => r.id === ruleId);
    must(line, "Reorder rule");
    const want = qty ?? line.to_order;
    if (!(want > 0)) throw new UserError(t("Nothing to order for {c}: forecast is above the minimum", { c: line.code }));
    const choice = chooseVendor(S, line.product_id, want);
    if (!choice) throw new UserError(t("{c} has no vendor price: add one in Purchase → Vendor prices before ordering", { c: line.code }));
    let rfq = findOpenRFQ(S, choice.vp.vendor_id);
    const rfqId = rfq ? rfq.id : createRFQ(S, { vendor_id: choice.vp.vendor_id, origin: auto ? "auto-replenishment" : "replenishment" });
    rfq = S.get("SELECT * FROM purchase_order WHERE id = ?", [rfqId]);
    addPurchaseLine(S, rfqId, { product_id: line.product_id, qty: choice.qty }, { quiet: true });
    // Link the deliveries waiting for this product to the RFQ ("replenished by").
    const waiting = S.all(`SELECT DISTINCT k.id FROM picking k JOIN move m ON m.picking_id = k.id
      WHERE k.type = 'out' AND k.state NOT IN ('done','cancel') AND m.product_id = ? AND m.state = 'open' AND m.reserved_qty < m.demand_qty`, [line.product_id]);
    for (const k of waiting) link(S, "picking", k.id, "purchase_order", rfqId, "replenished by");
    logEvent(S, {
      command: auto ? "autoReplenish" : "orderReplenishment", doc_type: "purchase_order", doc_id: rfqId, doc_number: rfq.number,
      message: `Replenishment ${line.code}: forecast ${line.forecast}${line.in_rfq ? ` + ${line.in_rfq} on RFQs` : ""} < min ${line.min_qty} → order ${choice.qty} (max ${line.max_qty} − ${line.forecast + line.in_rfq}) on ${rfq.number}. ${choice.reason}`,
      payload: { product: line.code, on_hand: line.on_hand, forecast: line.forecast, min: line.min_qty, max: line.max_qty, to_order: line.to_order, ordered: choice.qty, vendor: choice.vp.vendor_name },
      tables: { read: ["reorder_rule", "stock_quant", "move", "vendor_price"], write: ["purchase_order", "purchase_line", "doc_link"] },
    });
    return rfqId;
  });
}

export function setRuleAuto(S, ruleId, auto) {
  return S.tx(() => {
    const r = must(S.get("SELECT r.*, p.code FROM reorder_rule r JOIN product p ON p.id = r.product_id WHERE r.id = ?", [ruleId]), "Reorder rule");
    S.update("reorder_rule", ruleId, { auto: auto ? 1 : 0 });
    logEvent(S, { command: "automateRule", doc_type: "product", doc_id: r.product_id, doc_number: r.code, message: `Reorder rule ${r.code} set to ${auto ? "automatic" : "manual"}`, tables: { write: ["reorder_rule"] } });
    if (auto) runAutoRules(S);
  });
}
export function snoozeRule(S, ruleId, days = 7) {
  return S.tx(() => {
    const r = must(S.get("SELECT r.*, p.code FROM reorder_rule r JOIN product p ON p.id = r.product_id WHERE r.id = ?", [ruleId]), "Reorder rule");
    const until = addDays(S.today(), days);
    S.update("reorder_rule", ruleId, { snoozed_until: until });
    logEvent(S, { command: "snoozeRule", doc_type: "product", doc_id: r.product_id, doc_number: r.code, message: `Replenishment of ${r.code} snoozed until ${until}`, tables: { write: ["reorder_rule"] } });
  });
}

let running = false;
/** Automatic rules: order whatever they need (called after any forecast change). */
export function runAutoRules(S, { all = false } = {}) {
  if (running) return [];
  running = true;
  const created = [];
  try {
    for (const line of replenishmentList(S)) {
      if (!(line.auto || all) || line.to_order <= 0) continue;
      if (!chooseVendor(S, line.product_id, line.to_order)) continue;
      created.push(orderReplenishment(S, line.id, { auto: true }));
    }
  } finally { running = false; }
  return created;
}
onForecastChange((S) => runAutoRules(S));

export { forecastQty };
