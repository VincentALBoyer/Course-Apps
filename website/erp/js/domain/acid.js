/* ACID demo (session 2/3): simulate a crash in the middle of a goods
 * receipt, on a sandbox copy of the company. With a transaction the
 * half-done work is rolled back (consistent); without one, stock goes up
 * but the purchase order and the receipt are not updated (inconsistent). */
import { UserError } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";

function state(S, k) {
  const m = S.get("SELECT * FROM move WHERE picking_id = ? AND state = 'open' ORDER BY id LIMIT 1", [k.id]);
  return {
    on_hand: S.val("SELECT COALESCE(on_hand, 0) FROM stock_quant WHERE product_id = ?", [m.product_id]) || 0,
    received_qty: m.purchase_line_id ? S.val("SELECT received_qty FROM purchase_line WHERE id = ?", [m.purchase_line_id]) : null,
    receipt_state: S.val("SELECT state FROM picking WHERE id = ?", [k.id]),
    move: m,
  };
}

/** Returns the steps, the state before/after, and whether the copy stays consistent. The real company is untouched. */
export function crashDemo(S, pickingId, { atomic = true } = {}) {
  const k = S.get("SELECT * FROM picking WHERE id = ? AND type = 'in' AND state = 'ready'", [pickingId]);
  if (!k) throw new UserError(t("Choose an open receipt (WH/IN, Ready)"));
  const sandbox = S.clone();
  try {
    const before = state(sandbox, k);
    const m = before.move;
    const code = sandbox.val("SELECT code FROM product WHERE id = ?", [m.product_id]);
    const steps = [
      { sql: `UPDATE stock_quant SET on_hand = on_hand + ${m.demand_qty} WHERE product_id = ${m.product_id}`, label: t("1. Add {q} × {c} to stock", { q: m.demand_qty, c: code }) },
      { crash: true, label: t("💥 Power failure / browser crash") },
      { sql: `UPDATE purchase_line SET received_qty = received_qty + ${m.demand_qty} WHERE id = ${m.purchase_line_id}`, label: t("2. Update the purchase order's received quantity") },
      { sql: `UPDATE picking SET state = 'done' WHERE id = ${k.id}`, label: t("3. Mark the receipt done") },
    ];
    const log = [];
    const run = () => {
      for (const s of steps) {
        if (s.crash) { log.push({ label: s.label, status: "crash" }); throw new Error("CRASH"); }
        sandbox.db.run(s.sql);
        log.push({ label: s.label, status: "done", sql: s.sql });
      }
    };
    if (atomic) {
      log.push({ label: "BEGIN TRANSACTION", status: "sql" });
      sandbox.db.run("BEGIN");
      try { run(); sandbox.db.run("COMMIT"); } catch (e) { sandbox.db.run("ROLLBACK"); log.push({ label: t("ROLLBACK — the database undoes step 1 when it restarts"), status: "rollback" }); }
    } else {
      try { run(); } catch (e) { log.push({ label: t("No transaction: step 1 is already saved, steps 2–3 never happen"), status: "lost" }); }
    }
    const after = state(sandbox, k);
    const stockMoved = after.on_hand - before.on_hand;
    const poMoved = (after.received_qty || 0) - (before.received_qty || 0);
    const consistent = stockMoved === poMoved && (stockMoved === 0) === (after.receipt_state !== "done");
    return {
      atomic, product: code, steps: log,
      before: { on_hand: before.on_hand, received_qty: before.received_qty, receipt_state: before.receipt_state },
      after: { on_hand: after.on_hand, received_qty: after.received_qty, receipt_state: after.receipt_state },
      consistent,
      explanation: consistent
        ? t("Consistent: stock, purchase order and receipt all agree (nothing happened). Atomicity: all or nothing.")
        : t("Inconsistent: stock went up by {s} but the purchase order still shows {r} received and the receipt is still open. Somebody will receive (and pay) these goods twice.", { s: stockMoved, r: after.received_qty }),
    };
  } finally { sandbox.close(); }
}
