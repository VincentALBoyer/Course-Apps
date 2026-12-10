/* CRM: opportunities in a pipeline (a *deal*, not a transaction: it has no
 * product lines). New Quotation creates the sales document. Also the
 * customer lifecycle and simulated NPS answers after deliveries. */
import { UserError, toCents, rngFrom, clamp, isISODate } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, must, currentActor } from "./core.js?v=dev";
import { createQuotation } from "./sales.js?v=dev";
import { onOrderDelivered } from "./hooks.js?v=dev";

export function stages(S) { return S.all("SELECT * FROM crm_stage ORDER BY sequence"); }

export function createOpportunity(S, data) {
  const name = String(data.name || "").trim();
  if (!name) throw new UserError(t("Opportunity name is required"));
  const partner = S.get("SELECT * FROM partner WHERE id = ?", [data.partner_id]);
  if (!partner || !partner.is_customer) throw new UserError(t("Choose a customer"));
  const stage = data.stage_id ? S.get("SELECT * FROM crm_stage WHERE id = ?", [data.stage_id]) : S.get("SELECT * FROM crm_stage ORDER BY sequence LIMIT 1");
  if (!stage) throw new UserError(t("Unknown stage"));
  const rev = data.expected_revenue ?? 0;
  if (!(rev >= 0)) throw new UserError(t("Expected revenue must be ≥ 0"));
  if (data.expected_close && !isISODate(data.expected_close)) throw new UserError(t("Expected closing must be a date (yyyy-mm-dd)"));
  return S.tx(() => {
    const id = S.insert("opportunity", {
      name, partner_id: partner.id, expected_revenue: rev, probability: data.probability ?? stage.probability,
      stage_id: stage.id, expected_close: data.expected_close || null, priority: data.priority || 0,
      status: stage.is_won ? "won" : "open", created_at: S.today(), closed_at: stage.is_won ? S.today() : null,
      source: data.source || (currentActor() === "user" ? "manual" : currentActor()),
    });
    logEvent(S, { command: "createOpportunity", doc_type: "opportunity", doc_id: id, doc_number: name, message: `Opportunity "${name}" created for ${partner.name} (${(rev / 100).toFixed(2)} expected, stage ${stage.name})`, tables: { write: ["opportunity"] } });
    return id;
  });
}

export function updateOpportunity(S, id, data) {
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [id]), "Opportunity");
    const upd = {};
    for (const k of ["name", "expected_revenue", "probability", "expected_close", "priority", "partner_id"]) if (data[k] !== undefined) upd[k] = data[k];
    if (upd.name !== undefined && !String(upd.name).trim()) throw new UserError(t("Opportunity name is required"));
    if (upd.probability !== undefined && !(upd.probability >= 0 && upd.probability <= 100)) throw new UserError(t("Probability must be between 0 and 100"));
    S.update("opportunity", id, upd);
    logEvent(S, { command: "updateOpportunity", doc_type: "opportunity", doc_id: id, doc_number: op.name, message: `Opportunity "${op.name}" updated`, payload: upd, tables: { write: ["opportunity"] } });
  });
}

/** Drag a card to another column. The Won column marks the deal as won. */
export function moveStage(S, id, stageId) {
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [id]), "Opportunity");
    const st = must(S.get("SELECT * FROM crm_stage WHERE id = ?", [stageId]), "Stage");
    if (op.status === "lost") throw new UserError(t("Restore the lost opportunity before moving it"));
    const upd = { stage_id: st.id, probability: st.probability };
    if (st.is_won) Object.assign(upd, { status: "won", closed_at: S.today() });
    else if (op.status === "won") Object.assign(upd, { status: "open", closed_at: null });
    S.update("opportunity", id, upd);
    logEvent(S, { command: st.is_won ? "markWon" : "moveStage", doc_type: "opportunity", doc_id: id, doc_number: op.name, message: `Opportunity "${op.name}" moved to ${st.name} (probability ${st.probability}%)`, tables: { write: ["opportunity"] } });
  });
}

export function markWon(S, id) {
  const won = S.get("SELECT id FROM crm_stage WHERE is_won = 1 ORDER BY sequence LIMIT 1");
  return moveStage(S, id, won.id);
}

export function markLost(S, id, reason) {
  if (!reason || !String(reason).trim()) throw new UserError(t("Give a lost reason (it feeds the win/loss analysis)"));
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [id]), "Opportunity");
    S.update("opportunity", id, { status: "lost", lost_reason: String(reason).trim(), probability: 0, closed_at: S.today() });
    logEvent(S, { command: "markLost", doc_type: "opportunity", doc_id: id, doc_number: op.name, message: `Opportunity "${op.name}" lost: ${reason}`, tables: { write: ["opportunity"] } });
  });
}

export function restoreOpportunity(S, id) {
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [id]), "Opportunity");
    const st = S.get("SELECT * FROM crm_stage WHERE id = ?", [op.stage_id]);
    S.update("opportunity", id, { status: st.is_won ? "won" : "open", lost_reason: null, probability: st.probability, closed_at: null });
    logEvent(S, { command: "restoreOpportunity", doc_type: "opportunity", doc_id: id, doc_number: op.name, message: `Opportunity "${op.name}" restored`, tables: { write: ["opportunity"] } });
  });
}

export function addActivity(S, oppId, { type = "call", due_date = null, summary = "" }) {
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [oppId]), "Opportunity");
    if (!String(summary).trim()) throw new UserError(t("Write a short summary for the activity"));
    const id = S.insert("activity", { opportunity_id: oppId, type, due_date: due_date || S.today(), summary: String(summary).trim() });
    logEvent(S, { command: "scheduleActivity", doc_type: "opportunity", doc_id: oppId, doc_number: op.name, message: `Activity scheduled (${type}, ${due_date || S.today()}): ${summary}`, tables: { write: ["activity"] } });
    return id;
  });
}
export function completeActivity(S, actId) {
  return S.tx(() => {
    const a = must(S.get("SELECT * FROM activity WHERE id = ?", [actId]), "Activity");
    S.update("activity", actId, { done: 1 });
    logEvent(S, { command: "completeActivity", doc_type: "opportunity", doc_id: a.opportunity_id, message: `Activity done: ${a.summary}`, tables: { write: ["activity"] } });
  });
}

/** New Quotation from an opportunity: copies the customer; the products are chosen on the quotation. */
export function newQuotationFromOpportunity(S, oppId) {
  return S.tx(() => {
    const op = must(S.get("SELECT * FROM opportunity WHERE id = ?", [oppId]), "Opportunity");
    if (op.status === "lost") throw new UserError(t("This opportunity is lost: restore it first"));
    return createQuotation(S, { partner_id: op.partner_id, opportunity_id: oppId });
  });
}

export function opportunityDetail(S, id) {
  const op = must(S.get(`SELECT o.*, p.name AS partner_name, p.code AS partner_code, s.name AS stage_name, s.is_won
    FROM opportunity o JOIN partner p ON p.id = o.partner_id JOIN crm_stage s ON s.id = o.stage_id WHERE o.id = ?`, [id]), "Opportunity");
  op.activities = S.all("SELECT * FROM activity WHERE opportunity_id = ? ORDER BY done, due_date", [id]);
  op.quotations = S.all("SELECT id, number, state FROM sale_order WHERE opportunity_id = ? ORDER BY id", [id]);
  return op;
}

export function setLifecycle(S, partnerId, stage, reason = "") {
  return S.tx(() => {
    const p = must(S.get("SELECT * FROM partner WHERE id = ?", [partnerId]), "Customer");
    S.update("partner", partnerId, { lifecycle_stage: stage });
    logEvent(S, { command: "setLifecycle", doc_type: "partner", doc_id: partnerId, doc_number: p.code, message: `${p.name}: lifecycle ${p.lifecycle_stage || "—"} → ${stage}${reason ? ` (${reason})` : ""}`, tables: { write: ["partner"] } });
  });
}

/**
 * Simulated NPS survey after an order is completely delivered: promoters
 * when on time and in one go; late or split deliveries lower the score.
 */
export function recordNps(S, orderId) {
  const o = S.get("SELECT * FROM sale_order WHERE id = ?", [orderId]);
  if (!o || S.get("SELECT 1 FROM nps_response WHERE sale_order_id = ?", [orderId])) return null;
  const deliveries = S.all("SELECT * FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND type = 'out' AND state = 'done'", [orderId]);
  const late = deliveries.some((k) => k.done_date > o.commitment_date);
  const split = deliveries.length > 1;
  const r = S.get("SELECT SUM(qty) AS q, SUM(delivered_qty) AS d FROM sale_line WHERE order_id = ?", [orderId]);
  const short = r.d < r.q;
  const rng = rngFrom(`${S.setting("seed", "")}|nps|${o.number}`);
  let score = rng.pick([8, 9, 9, 10, 10, 9, 8, 10]);
  const reasons = [];
  if (late) { score -= 3 + rng.int(0, 2); reasons.push("late delivery"); }
  if (split) { score -= 2; reasons.push("split delivery"); }
  if (short) { score -= 2; reasons.push("incomplete order"); }
  score = clamp(score, 0, 10);
  const id = S.insert("nps_response", { partner_id: o.partner_id, sale_order_id: orderId, score, date: S.today(), reason: reasons.join(", ") || "on time and complete" });
  logEvent(S, { command: "npsSurvey", doc_type: "sale_order", doc_id: orderId, doc_number: o.number, message: `NPS survey for ${o.number}: score ${score}/10 (${reasons.join(", ") || "on time and complete"})`, tables: { write: ["nps_response"] } });
  return id;
}
onOrderDelivered((S, orderId) => recordNps(S, orderId));

export const revenueIn = toCents;
