/* Flow graph → SVG markup (string, so the deliverable can embed it). */
import { KIND_LABEL, kindOf } from "../domain/flow.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { fmtMoney } from "../core/util.js?v=dev";
import { STATE_LABEL } from "./components.js?v=dev";

const COLORS = {
  opportunity: "#7c3aed", sale_order: "#0f766e", picking_out: "#2563eb", invoice_out: "#d97706", payment_out: "#059669",
  purchase_order: "#b45309", picking_in: "#4f46e5", invoice_in: "#dc2626", payment_in: "#be185d",
};
const HREF = { opportunity: "#/crm/opportunity/", sale_order: "#/sales/order/", picking: "#/inventory/picking/", purchase_order: "#/purchase/order/", invoice: "#/invoicing/invoice/", payment: "#/invoicing/payments?" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** visible: Set of node keys to show at full opacity (replay); null = all. */
export function flowSvg(g, { visible = null, links = true, highlight = null } = {}) {
  const byKey = Object.fromEntries(g.nodes.map((n) => [n.key, n]));
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g.width} ${g.height}" width="${g.width}" height="${g.height}" class="flow-svg" role="img" aria-label="${esc(t("Document flow"))}" font-family="system-ui, sans-serif">`);
  parts.push(`<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#888"/></marker></defs>`);
  // lanes
  parts.push(`<text x="8" y="${g.laneTop[0] - 6}" font-size="11" fill="#888">${esc(t("Order to cash (O2C)"))}</text>`);
  if (g.hasP2P) {
    parts.push(`<line x1="0" x2="${g.width}" y1="${g.laneTop[1] - 22}" y2="${g.laneTop[1] - 22}" stroke="#8884" stroke-dasharray="4 4"/>`);
    parts.push(`<text x="8" y="${g.laneTop[1] - 6}" font-size="11" fill="#888">${esc(t("Procure to pay (P2P)"))}</text>`);
  }
  for (const e of g.edges) {
    const a = byKey[e.from], b = byKey[e.to];
    if (!a || !b) continue;
    const vis = !visible || (visible.has(a.key) && visible.has(b.key));
    const forward = b.x >= a.x + a.w - 1;
    const skip = forward && a.y === b.y && b.col - a.col >= 2; // jump over the nodes in between: arc above
    let d;
    if (skip) {
      const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2, y = a.y, lift = 26;
      d = `M${x1},${y} C${x1},${y - lift} ${x2},${y - lift} ${x2},${y}`;
    } else if (forward) {
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mx = (x1 + x2) / 2;
      d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
    } else {
      const x1 = a.x + a.w / 2, y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y;
      d = `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
    }
    parts.push(`<path d="${d}" fill="none" stroke="#888" stroke-width="1.4" marker-end="url(#arr)" opacity="${vis ? 1 : 0.12}"><title>${esc(t(e.relation))}</title></path>`);
  }
  for (const n of g.nodes) {
    const kind = kindOf(n);
    const col = COLORS[kind] || "#555";
    const vis = !visible || visible.has(n.key);
    const hl = highlight === n.key;
    const label = String(n.label || "").length > 22 ? String(n.label).slice(0, 21) + "…" : n.label;
    const kl = t(KIND_LABEL[kind] || kind), sl = n.state ? t(STATE_LABEL[n.state] || n.state) : "";
    const sub = !sl || sl === kl ? kl : `${kl} · ${sl}`;
    const maxCh = Math.floor(((n.w || 178) - 22) / 5.1); // ~5.1 px per character at 10.5 px
    const subShown = sub.length > maxCh ? sub.slice(0, maxCh - 1) + "…" : sub;
    const node = `<g opacity="${vis ? 1 : 0.15}" class="fnode" data-key="${esc(n.key)}">
      <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" fill="${col}22" stroke="${col}" stroke-width="${hl ? 3 : 1.5}"/>
      <rect x="${n.x}" y="${n.y}" width="6" height="${n.h}" rx="3" fill="${col}"/>
      <text x="${n.x + 14}" y="${n.y + 20}" font-size="13" font-weight="600" fill="currentColor">${esc(label)}</text>
      <text x="${n.x + 14}" y="${n.y + 36}" font-size="10.5" fill="currentColor" opacity="0.8">${esc(subShown)}</text>
      ${n.amount ? `<text x="${n.x + 14}" y="${n.y + 51}" font-size="10.5" fill="currentColor" opacity="0.75">${esc(fmtMoney(n.amount, { decimals: 0 }))}</text>` : ""}
      <title>${esc(n.label)} — ${esc(sub)}${n.date ? " — " + esc(n.date) : ""}</title></g>`;
    parts.push(links && HREF[n.type] ? `<a href="${HREF[n.type]}${n.type === "payment" ? "" : n.id}">${node}</a>` : node);
  }
  parts.push("</svg>");
  return parts.join("");
}
