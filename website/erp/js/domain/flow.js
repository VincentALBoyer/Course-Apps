/* Flow view: the graph of documents linked to a selected document (or the
 * whole company), from doc_link. Layout in two lanes: order-to-cash on top,
 * procure-to-pay below, columns in process order. */

const NODE_SQL = {
  opportunity: "SELECT id, name AS label, status AS state, created_at AS date, expected_revenue AS amount FROM opportunity WHERE id = ?",
  sale_order: "SELECT id, number AS label, state, order_date AS date, NULL AS amount FROM sale_order WHERE id = ?",
  picking: "SELECT id, number AS label, state, COALESCE(done_date, scheduled_date) AS date, type AS sub FROM picking WHERE id = ?",
  purchase_order: "SELECT id, number AS label, state, order_date AS date FROM purchase_order WHERE id = ?",
  invoice: "SELECT id, COALESCE(number, CASE type WHEN 'out' THEN 'Draft invoice' ELSE 'Draft bill' END) AS label, CASE WHEN state = 'posted' THEN payment_state ELSE state END AS state, COALESCE(invoice_date, created_at) AS date, type AS sub, amount_total AS amount FROM invoice WHERE id = ?",
  payment: "SELECT y.id, y.number AS label, 'done' AS state, y.date, i.type AS sub, y.amount FROM payment y JOIN invoice i ON i.id = y.invoice_id WHERE y.id = ?",
};

/** Column (process step) and lane of each node kind. */
function slot(n) {
  switch (n.type) {
    case "opportunity": return { lane: 0, col: 0 };
    case "sale_order": return { lane: 0, col: 1 };
    case "picking": return n.sub === "out" ? { lane: 0, col: 2 } : { lane: 1, col: 3 };
    case "purchase_order": return { lane: 1, col: 2 };
    case "invoice": return n.sub === "out" ? { lane: 0, col: 4 } : { lane: 1, col: 4 };
    case "payment": return n.sub === "out" ? { lane: 0, col: 5 } : { lane: 1, col: 5 };
    default: return { lane: 0, col: 0 };
  }
}
export const KIND_LABEL = {
  opportunity: "Opportunity", sale_order: "Sales order", purchase_order: "Purchase order",
  picking_out: "Delivery", picking_in: "Receipt", invoice_out: "Customer invoice", invoice_in: "Vendor bill",
  payment_out: "Customer payment", payment_in: "Vendor payment",
};
export function kindOf(n) {
  if (n.type === "picking" || n.type === "invoice") return `${n.type}_${n.sub}`;
  if (n.type === "payment") return n.sub === "out" ? "payment_out" : "payment_in";
  return n.type;
}

/** BFS over doc_link from a start document (both directions). start = null → every linked document. */
export function flowGraph(S, start = null, { maxNodes = 120 } = {}) {
  const key = (t, i) => `${t}:${i}`;
  const nodes = new Map();
  const edges = [];
  const edgeSeen = new Set();
  const addNode = (type, id) => {
    const k = key(type, id);
    if (nodes.has(k) || !NODE_SQL[type]) return nodes.has(k);
    const r = S.get(NODE_SQL[type], [id]);
    if (!r) return false;
    nodes.set(k, { key: k, type, id, label: r.label, state: r.state, date: r.date, sub: r.sub || null, amount: r.amount ?? null });
    return true;
  };
  const links = start ? null : S.all("SELECT * FROM doc_link ORDER BY id");
  const queue = [];
  if (start) { if (addNode(start.type, start.id)) queue.push(key(start.type, start.id)); }
  else for (const l of links) { addNode(l.from_type, l.from_id); addNode(l.to_type, l.to_id); }
  const pushEdge = (l) => {
    const ek = `${l.from_type}:${l.from_id}>${l.to_type}:${l.to_id}:${l.relation}`;
    if (edgeSeen.has(ek)) return;
    edgeSeen.add(ek);
    edges.push({ from: key(l.from_type, l.from_id), to: key(l.to_type, l.to_id), relation: l.relation });
  };
  if (start) {
    while (queue.length && nodes.size < maxNodes) {
      const k = queue.shift();
      const [type, id] = k.split(":");
      const ls = S.all("SELECT * FROM doc_link WHERE (from_type = ? AND from_id = ?) OR (to_type = ? AND to_id = ?)", [type, Number(id), type, Number(id)]);
      for (const l of ls) {
        for (const [t2, i2] of [[l.from_type, l.from_id], [l.to_type, l.to_id]]) {
          const k2 = key(t2, i2);
          if (!nodes.has(k2) && nodes.size < maxNodes && addNode(t2, i2)) queue.push(k2);
        }
        if (nodes.has(key(l.from_type, l.from_id)) && nodes.has(key(l.to_type, l.to_id))) pushEdge(l);
      }
    }
  } else for (const l of links) if (nodes.has(key(l.from_type, l.from_id)) && nodes.has(key(l.to_type, l.to_id))) pushEdge(l);
  return layout([...nodes.values()], edges);
}

/** Assign x, y: column by process step, stacked rows within the lane. */
export function layout(nodes, edges, { colW = 205, rowH = 74, laneGap = 40, nodeW = 178, nodeH = 58 } = {}) {
  const groups = {};
  for (const n of nodes) {
    const s = slot(n);
    n.lane = s.lane; n.col = s.col;
    (groups[`${s.lane}:${s.col}`] = groups[`${s.lane}:${s.col}`] || []).push(n);
  }
  const laneRows = [0, 0];
  for (const [k, g] of Object.entries(groups)) {
    g.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")) || a.id - b.id);
    const lane = Number(k.split(":")[0]);
    laneRows[lane] = Math.max(laneRows[lane], g.length);
  }
  const laneTop = [40, 40 + Math.max(1, laneRows[0]) * rowH + laneGap + 20];
  for (const g of Object.values(groups)) g.forEach((n, i) => { n.x = 20 + n.col * colW; n.y = laneTop[n.lane] + i * rowH; n.w = nodeW; n.h = nodeH; });
  const width = 20 + 6 * colW;
  const height = laneTop[1] + Math.max(1, laneRows[1]) * rowH + 10;
  return { nodes, edges, width, height, laneTop, hasP2P: laneRows[1] > 0 };
}

/** Events touching the graph's documents in order (for the replay slider). */
export function flowEvents(S, graph) {
  const keys = new Set(graph.nodes.map((n) => n.key));
  const docs = graph.nodes.map((n) => [n.type, n.id]);
  if (!docs.length) return [];
  const evs = S.all(`SELECT id, ts_virtual, command, doc_type, doc_id, doc_number, message FROM event_log WHERE doc_type IS NOT NULL ORDER BY id`);
  return evs.filter((e) => keys.has(`${e.doc_type}:${e.doc_id}`));
}
