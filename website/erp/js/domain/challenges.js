/* Incidents ("challenge packs") applied on top of each student's own
 * company. Events use roles, not names ("your best-selling product",
 * "the supplier of your highest-cost product"…), resolved by SQL on the
 * student's data. Answers are saved in the project file. */
import { UserError, addDays } from "../core/util.js?v=dev";
import { t, tr } from "../core/i18n.js?v=dev";
import { logEvent } from "./core.js?v=dev";
import { scheduleEvent, fireEvent } from "./clock.js?v=dev";

/** Role → { type: 'product'|'partner', id, label } resolved on this company. */
export function resolveRoles(S) {
  const r = {};
  const best = S.get(`SELECT p.id, p.code, p.name, COALESCE(SUM(l.qty), 0) AS sold FROM product p
      LEFT JOIN sale_line l ON l.product_id = p.id LEFT JOIN sale_order o ON o.id = l.order_id AND o.state = 'sale'
      WHERE p.active = 1 AND p.track_inventory = 1 GROUP BY p.id ORDER BY sold DESC, p.demand_weight DESC, p.sale_price DESC LIMIT 1`);
  if (best) r.best_product = { type: "product", id: best.id, label: `${best.code} ${best.name}` };
  const costly = S.get("SELECT id, code, name FROM product WHERE active = 1 ORDER BY cost DESC LIMIT 1");
  if (costly) r.costliest_product = { type: "product", id: costly.id, label: `${costly.code} ${costly.name}` };
  const supplierOf = (pid) => S.get(`SELECT p.id, p.name FROM vendor_price v JOIN partner p ON p.id = v.vendor_id WHERE v.product_id = ? ORDER BY v.price, v.lead_time_days LIMIT 1`, [pid]);
  if (best) { const s = supplierOf(best.id); if (s) r.main_supplier = { type: "partner", id: s.id, label: s.name }; }
  if (costly) { const s = supplierOf(costly.id); if (s) r.costliest_supplier = { type: "partner", id: s.id, label: s.name }; }
  const strat = S.get(`SELECT id, name FROM partner WHERE is_vendor = 1 AND kraljic_impact >= 3 AND kraljic_risk >= 3 ORDER BY kraljic_impact DESC, kraljic_risk DESC, id LIMIT 1`)
    || S.get(`SELECT p.id, p.name FROM partner p JOIN vendor_price v ON v.vendor_id = p.id GROUP BY p.id ORDER BY COUNT(*) DESC LIMIT 1`);
  if (strat) r.strategic_supplier = { type: "partner", id: strat.id, label: strat.name };
  const tops = S.all(`SELECT p.id, p.name, COALESCE(SUM(l.qty * l.unit_price), 0) AS rev FROM partner p
      LEFT JOIN sale_order o ON o.partner_id = p.id AND o.state = 'sale' LEFT JOIN sale_line l ON l.order_id = o.id
      WHERE p.is_customer = 1 AND COALESCE(p.lifecycle_stage, '') <> 'lost' GROUP BY p.id ORDER BY rev DESC, p.demand_avg_week DESC LIMIT 3`);
  if (tops[0]) r.top_customer = { type: "partner", id: tops[0].id, label: tops[0].name };
  if (tops[1]) r.second_customer = { type: "partner", id: tops[1].id, label: tops[1].name };
  return r;
}

/** The incidents of the module (one per session, plus a finance one). */
export const CHALLENGES = [
  {
    id: "s1-churn", session: 1,
    title: { en: "Incident 1 — a key customer churns", es: "Incidente 1 — un cliente clave se va" },
    story: { en: "{second_customer} tells your sales team they are moving to a competitor. Their open opportunities are lost.", es: "{second_customer} avisa a tu equipo de ventas que se va con la competencia. Sus oportunidades abiertas se pierden." },
    roles: ["second_customer"],
    events: [{ type: "churn", offset: 0, data: { partner_id: "second_customer", reason: "moved to a competitor" } }],
    questions: [
      { id: "q1", q: { en: "What did this customer represent for you (pipeline, segment, demand per week)? Use the CRM dashboard and KPI panel.", es: "¿Qué representaba este cliente (pipeline, segmento, demanda por semana)? Usa el tablero de CRM y el panel de KPI." } },
      { id: "q2", q: { en: "How did the churn rate and the open pipeline change? Give the numbers before/after.", es: "¿Cómo cambiaron la tasa de abandono (churn) y el pipeline abierto? Da los números antes/después." } },
      { id: "q3", q: { en: "Which signals in the CRM could have warned you earlier, and what retention action do you propose?", es: "¿Qué señales en el CRM pudieron avisarte antes y qué acción de retención propones?" } },
    ],
  },
  {
    id: "s2-price", session: 2,
    title: { en: "Incident 2 — a strategic supplier raises prices 15 %", es: "Incidente 2 — un proveedor estratégico sube precios 15 %" },
    story: { en: "{strategic_supplier} announces a 15 % increase on every price, effective today.", es: "{strategic_supplier} anuncia un aumento de 15 % en todos sus precios, a partir de hoy." },
    roles: ["strategic_supplier"],
    events: [{ type: "price_change", offset: 0, data: { vendor_id: "strategic_supplier", pct: 15 } }],
    questions: [
      { id: "q1", q: { en: "Which products are affected, and what is the new margin of each? (Purchase → Compare vendors)", es: "¿Qué productos se ven afectados y cuál es el nuevo margen de cada uno? (Compras → Comparar proveedores)" } },
      { id: "q2", q: { en: "Where is this supplier in your Kraljic matrix and what does that suggest?", es: "¿Dónde está este proveedor en tu matriz de Kraljic y qué sugiere?" } },
      { id: "q3", q: { en: "Your decision: accept, negotiate or switch (alternative sourcing)? Record it in the decision log with the reason.", es: "Tu decisión: ¿aceptar, negociar o cambiar de proveedor? Regístrala en la bitácora de decisiones con la razón." } },
    ],
  },
  {
    id: "s3-count", session: 3,
    title: { en: "Incident 3 — the physical count does not match the system", es: "Incidente 3 — el conteo físico no coincide con el sistema" },
    story: { en: "A cycle count finds fewer units of {best_product} on the shelf than the system says.", es: "Un conteo cíclico encuentra menos unidades de {best_product} en el anaquel de las que dice el sistema." },
    roles: ["best_product"],
    events: [{ type: "stock_discrepancy", offset: 0, data: { product_id: "best_product", delta: -2 } }],
    questions: [
      { id: "q1", q: { en: "Find the difference in Inventory → Physical inventory. What is the value of the difference at cost?", es: "Encuentra la diferencia en Inventario → Inventario físico. ¿Cuál es el valor de la diferencia a costo?" } },
      { id: "q2", q: { en: "What could explain it (theft, damage, a receipt or delivery recorded wrongly…)? Which documents would you check?", es: "¿Qué podría explicarlo (robo, daño, una recepción o entrega mal registrada…)? ¿Qué documentos revisarías?" } },
      { id: "q3", q: { en: "Apply the count. How does inventory accuracy relate to the ERP's integrity (one database, ACID)?", es: "Aplica el conteo. ¿Cómo se relaciona la exactitud del inventario con la integridad del ERP (una base de datos, ACID)?" } },
    ],
  },
  {
    id: "s4-surge", session: 4,
    title: { en: "Incident 4 — demand surge + supplier delay", es: "Incidente 4 — aumento de demanda + retraso del proveedor" },
    story: { en: "Demand for {best_product} triples for two weeks while {main_supplier} announces 10 days of delay. Its next bill will need a careful check, and {top_customer} will pay late.", es: "La demanda de {best_product} se triplica por dos semanas mientras {main_supplier} anuncia 10 días de retraso. Su siguiente factura necesitará una revisión cuidadosa y {top_customer} pagará tarde." },
    roles: ["best_product", "main_supplier", "top_customer"],
    events: [
      { type: "demand_change", offset: 0, data: { product_id: "best_product", factor: 3, until_offset: 14 } },
      { type: "vendor_delay", offset: 0, data: { vendor_id: "main_supplier", days: 10, until_offset: 14 } },
      { type: "bill_error", offset: 0, data: { vendor_id: "main_supplier", qty_delta: 1 } },
      { type: "late_payment", offset: 0, data: { partner_id: "top_customer", extra_days: 20, until_offset: 30 } },
    ],
    questions: [
      { id: "q1", q: { en: "Simulate 2–4 weeks. What happened to OTIF, stockouts and NPS? Give the numbers.", es: "Simula 2–4 semanas. ¿Qué pasó con OTIF, faltantes y NPS? Da los números." } },
      { id: "q2", q: { en: "What did you change in replenishment (min/max, vendor choice, manual orders)? Why?", es: "¿Qué cambiaste en el reabastecimiento (mín/máx, elección de proveedor, pedidos manuales)? ¿Por qué?" } },
      { id: "q3", q: { en: "The supplier's bill did not match the receipt. How did you detect and fix it (three-way match)?", es: "La factura del proveedor no coincidía con la recepción. ¿Cómo lo detectaste y corregiste (conciliación de tres vías)?" } },
      { id: "q4", q: { en: "How did the late payment change DSO and the cash-to-cash cycle?", es: "¿Cómo cambió el pago tardío el DSO y el ciclo de conversión de efectivo?" } },
    ],
  },
];

const fill = (text, roles) => text.replace(/\{(\w+)\}/g, (m, k) => (roles[k] ? roles[k].label : m));

/** Apply an incident: resolve roles, schedule its events, store its questions. */
export function applyChallenge(S, challengeId) {
  const c = CHALLENGES.find((x) => x.id === challengeId);
  if (!c) throw new UserError(`Unknown challenge ${challengeId}`);
  if (S.get("SELECT 1 FROM challenge WHERE pack_id = ?", [challengeId])) throw new UserError(t("This incident is already applied"));
  const roles = resolveRoles(S);
  for (const r of c.roles) if (!roles[r]) throw new UserError(t("This incident needs more data first (role {r} not found). Import your master data before applying it.", { r }));
  const today = S.today();
  return S.tx(() => {
    for (const ev of c.events) {
      const data = {};
      for (const [k, v] of Object.entries(ev.data)) {
        if (k === "until_offset") data.until = addDays(today, ev.offset + v);
        else data[k] = typeof v === "string" && roles[v] ? roles[v].id : v;
      }
      scheduleEvent(S, { on_date: addDays(today, ev.offset), type: ev.type, data, source: `challenge:${c.id}` });
    }
    const questions = c.questions.map((q) => ({ id: q.id, q: { en: fill(q.q.en, roles), es: fill(q.q.es, roles) } }));
    const id = S.insert("challenge", {
      pack_id: c.id, title: c.title.en, applied_on: today,
      roles_json: JSON.stringify(Object.fromEntries(c.roles.map((r) => [r, roles[r]]))), questions_json: JSON.stringify(questions),
    });
    logEvent(S, { command: "applyChallenge", message: `Incident applied: ${c.title.en}. ${fill(c.story.en, roles)}`, payload: { challenge: c.id }, tables: { write: ["challenge", "scheduled_event"] } });
    // Events dated today fire now, so the student sees the effect immediately.
    for (const ev of S.all("SELECT * FROM scheduled_event WHERE done = 0 AND on_date <= ? ORDER BY id", [today])) fireEvent(S, ev);
    return id;
  });
}

export function challengeList(S) {
  return CHALLENGES.map((c) => {
    const row = S.get("SELECT * FROM challenge WHERE pack_id = ?", [c.id]);
    const roles = row ? JSON.parse(row.roles_json || "{}") : null;
    const questions = row ? JSON.parse(row.questions_json || "[]") : c.questions;
    const answers = row ? Object.fromEntries(S.all("SELECT question_id, answer FROM challenge_answer WHERE challenge_id = ?", [row.id]).map((a) => [a.question_id, a.answer])) : {};
    return { ...c, applied: !!row, row, story_text: roles ? fill(tr(c.story), roles) : tr(c.story), questions, answers };
  });
}

export function saveChallengeAnswer(S, challengeRowId, questionId, answer) {
  S.tx(() => {
    S.run(`INSERT INTO challenge_answer(challenge_id, question_id, answer, saved_at) VALUES (?,?,?,?)
      ON CONFLICT(challenge_id, question_id) DO UPDATE SET answer = excluded.answer, saved_at = excluded.saved_at`, [challengeRowId, questionId, answer, S.today()]);
  });
}
