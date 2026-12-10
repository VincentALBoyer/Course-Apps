/* Graded SQL assignments. Students see the questions only; the reference
 * queries live in the instructor's answer key (not published). The
 * checker re-runs the student's saved query and the reference query on
 * the student's own file and compares the results. */

export const SQL_SETS = {
  A: {
    title: { en: "SQL set A — master data and joins (mid delivery)", es: "SQL serie A — datos maestros y joins (entrega intermedia)" },
    questions: [
      { id: "A1", q: { en: "List every customer with its segment and the total expected revenue of its open opportunities (0 if none). Columns: customer, segment, open_pipeline.", es: "Lista cada cliente con su segmento y el ingreso esperado total de sus oportunidades abiertas (0 si no tiene). Columnas: customer, segment, open_pipeline." }, hint: "partner LEFT JOIN opportunity … GROUP BY" },
      { id: "A2", q: { en: "For each product, the cheapest vendor price, that vendor's name and its lead time. Columns: product_code, vendor, price, lead_time_days.", es: "Para cada producto, el precio de proveedor más barato, el nombre de ese proveedor y su tiempo de entrega. Columnas: product_code, vendor, price, lead_time_days." }, hint: "vendor_price JOIN partner JOIN product; MIN(price) per product (prices are in cents)" },
      { id: "A3", q: { en: "Products that can be sold but have no vendor price (sold but no supplier). Column: product_code.", es: "Productos que se pueden vender pero no tienen precio de proveedor (se venden pero no tienen proveedor). Columna: product_code." }, hint: "NOT EXISTS / LEFT JOIN … IS NULL" },
      { id: "A4", q: { en: "Kraljic quadrant of each supplier (impact ≥ 3 is high, risk ≥ 3 is high): strategic, leverage, bottleneck or non_critical. Columns: supplier, quadrant.", es: "Cuadrante de Kraljic de cada proveedor (impacto ≥ 3 es alto, riesgo ≥ 3 es alto): strategic, leverage, bottleneck o non_critical. Columnas: supplier, quadrant." }, hint: "CASE WHEN kraljic_impact >= 3 AND kraljic_risk >= 3 THEN 'strategic' …" },
      { id: "A5", q: { en: "Products whose quantity on hand is below the reorder minimum. Columns: product_code, on_hand, min_qty.", es: "Productos cuya cantidad en existencia está por debajo del mínimo de reorden. Columnas: product_code, on_hand, min_qty." }, hint: "stock_quant JOIN reorder_rule JOIN product" },
      { id: "A6", q: { en: "Inventory value at standard cost by product category, highest first. Columns: category, inventory_value (in pesos).", es: "Valor del inventario a costo estándar por categoría de producto, de mayor a menor. Columnas: category, inventory_value (en pesos)." }, hint: "SUM(on_hand * cost) / 100.0" },
    ],
  },
  B: {
    title: { en: "SQL set B — transactions and KPIs (final delivery)", es: "SQL serie B — transacciones y KPI (entrega final)" },
    questions: [
      { id: "B1", q: { en: "Revenue (untaxed, in pesos) and margin by customer from posted customer invoices, best customer first. Columns: customer, revenue, margin.", es: "Ingresos (sin IVA, en pesos) y margen por cliente de las facturas de cliente publicadas, mejor cliente primero. Columnas: customer, revenue, margin." }, hint: "invoice_line.qty * unit_price, qty * cost; invoice.type = 'out' AND state = 'posted'" },
      { id: "B2", q: { en: "On-time rate of each supplier: receipts done by the expected date ÷ receipts done. Columns: supplier, receipts, on_time_rate.", es: "Tasa de puntualidad de cada proveedor: recepciones hechas antes de la fecha esperada ÷ recepciones hechas. Columnas: supplier, receipts, on_time_rate." }, hint: "picking.type = 'in' AND state = 'done'; done_date <= scheduled_date" },
      { id: "B3", q: { en: "Defect rate of each supplier: units rejected ÷ units received at goods receipt. Columns: supplier, defect_rate.", es: "Tasa de defectos de cada proveedor: unidades rechazadas ÷ unidades recibidas. Columnas: supplier, defect_rate." }, hint: "SUM(move.rejected_qty) / SUM(move.done_qty) on done receipts" },
      { id: "B4", q: { en: "DSO: accounts receivable ÷ revenue × days in period (both including IVA; period = start_date to virtual_date in settings). Column: dso.", es: "DSO: cuentas por cobrar ÷ ingresos × días del periodo (ambos con IVA; periodo = start_date a virtual_date en settings). Columna: dso." }, hint: "julianday(virtual_date) − julianday(start_date)" },
      { id: "B5", q: { en: "DPO: accounts payable ÷ purchases (posted vendor bills) × days in period. Column: dpo.", es: "DPO: cuentas por pagar ÷ compras (facturas de proveedor publicadas) × días del periodo. Columna: dpo." }, hint: "same pattern as B4 with invoice.type = 'in'" },
      { id: "B6", q: { en: "DIO: average daily inventory value (stock_snapshot) ÷ COGS of posted customer invoices × days in period. Column: dio.", es: "DIO: valor promedio diario del inventario (stock_snapshot) ÷ costo de ventas de las facturas de cliente × días del periodo. Columna: dio." }, hint: "AVG of the daily SUM(value) in stock_snapshot; COGS = SUM(qty * cost)" },
      { id: "B7", q: { en: "OTIF: share of sales orders due (commitment_date ≤ virtual date) whose stock-tracked quantity was fully delivered by the commitment date. Column: otif.", es: "OTIF: proporción de pedidos de venta vencidos (commitment_date ≤ fecha virtual) cuyas cantidades inventariables se entregaron completas antes de la fecha comprometida. Columna: otif." }, hint: "compare SUM(sale_line.qty) with SUM(move.done_qty) of deliveries done by commitment_date" },
      { id: "B8", q: { en: "Net Promoter Score from nps_response: % promoters (9–10) − % detractors (0–6), as a number between −100 and 100. Column: nps.", es: "Net Promoter Score de nps_response: % promotores (9–10) − % detractores (0–6), como número entre −100 y 100. Columna: nps." }, hint: "SUM(score >= 9), SUM(score <= 6), COUNT(*)" },
    ],
  },
};

/**
 * Compare two query results. Column order is ignored (columns matched by
 * sorted position of their values), row order ignored, numbers compared
 * with a relative tolerance (rounding).
 */
export function compareResults(student, reference, { tol = 0.01 } = {}) {
  if (!student || !reference) return { ok: false, reason: "missing result" };
  if (student.rows.length !== reference.rows.length) return { ok: false, reason: `expected ${reference.rows.length} rows, got ${student.rows.length}` };
  if (student.columns.length < reference.columns.length) return { ok: false, reason: `expected ${reference.columns.length} columns, got ${student.columns.length}` };
  const key = (v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v === null ? "" : String(v).trim().toLowerCase());
  const nCols = reference.columns.length;
  // Map each reference column to a student column with the same multiset of values.
  const colVals = (res, c) => res.rows.map((r) => r[c]);
  const sameCol = (a, b) => {
    const sa = a.map(key).sort(), sb = b.map(key).sort();
    return sa.every((x, i) => numEq(x, sb[i], tol));
  };
  const used = new Set();
  const mapping = [];
  for (let c = 0; c < nCols; c++) {
    const refCol = colVals(reference, c);
    let found = -1;
    for (let s = 0; s < student.columns.length; s++) {
      if (used.has(s)) continue;
      if (sameCol(colVals(student, s), refCol)) { found = s; break; }
    }
    if (found < 0) return { ok: false, reason: `no column matches "${reference.columns[c]}"` };
    used.add(found);
    mapping.push(found);
  }
  // Rows must match as tuples (order ignored).
  const tuple = (r, cols) => cols.map((c) => key(r[c]));
  const refRows = reference.rows.map((r) => tuple(r, [...Array(nCols).keys()]));
  const stuRows = student.rows.map((r) => tuple(r, mapping));
  const remaining = stuRows.slice();
  for (const rr of refRows) {
    const i = remaining.findIndex((sr) => sr.every((v, j) => numEq(v, rr[j], tol)));
    if (i < 0) return { ok: false, reason: "values differ" };
    remaining.splice(i, 1);
  }
  return { ok: true, reason: "match" };
}
function numEq(a, b, tol) {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
  const na = Number(a), nb = Number(b);
  if (a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb)) return Math.abs(na - nb) <= tol * Math.max(1, Math.abs(nb));
  return a === b;
}

export function saveSqlAnswer(S, setId, qid, query) {
  S.tx(() => {
    S.run("INSERT INTO sql_answer(set_id, question_id, query, saved_at) VALUES (?,?,?,?) ON CONFLICT(set_id, question_id) DO UPDATE SET query = excluded.query, saved_at = excluded.saved_at",
      [setId, qid, query, S.today()]);
  });
}

/** Run a read-only query; returns { columns, rows } or { error }. */
export function runQuery(S, sql) {
  try {
    const r = S.query(sql);
    return { columns: r.columns, rows: r.rows };
  } catch (e) { return { error: e.message }; }
}

/** Reference columns whose values are all rates in [0, 1] → × 100 (percent answers). */
function asPercent(res) {
  const scale = res.columns.map((_, c) => res.rows.length > 0 && res.rows.every((r) => r[c] === null || (typeof r[c] === "number" && r[c] >= 0 && r[c] <= 1)));
  if (!scale.some(Boolean)) return null;
  return { columns: res.columns, rows: res.rows.map((r) => r.map((v, c) => (scale[c] && typeof v === "number" ? v * 100 : v))) };
}

/**
 * Grade one saved answer against an answer-key question
 * ({ id, query, accept: [], percent: bool }) on the same database.
 * Returns { status: "missing" | "error" | "ok" | "wrong", reason }.
 */
export function gradeAnswer(S, keyQ, studentQuery) {
  if (!studentQuery || !studentQuery.trim()) return { status: "missing", reason: "no saved query" };
  const stu = runQuery(S, studentQuery);
  if (stu.error) return { status: "error", reason: stu.error };
  let last = null;
  for (const ref of [keyQ.query, ...(keyQ.accept || [])]) {
    const r = runQuery(S, ref);
    if (r.error) { last = { status: "wrong", reason: `reference query failed: ${r.error}` }; continue; }
    const cmp = compareResults(stu, r);
    if (cmp.ok) return { status: "ok", reason: ref === keyQ.query ? "match" : "match (accepted variant)" };
    if (keyQ.percent) { const p = asPercent(r); if (p && compareResults(stu, p).ok) return { status: "ok", reason: "match (as %)" }; }
    if (!last) last = { status: "wrong", reason: cmp.reason };
  }
  return last || { status: "wrong", reason: "values differ" };
}
