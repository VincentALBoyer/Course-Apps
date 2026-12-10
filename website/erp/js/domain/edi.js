/* Team mode without a server: documents are exchanged between companies
 * as small JSON files, like EDI / B2B messages. A purchase order sent by
 * one student becomes a sales quotation in the other student's company. */
import { UserError, norm } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";
import { logEvent, must } from "./core.js?v=dev";
import { savePartner } from "./master.js?v=dev";
import { createQuotation } from "./sales.js?v=dev";

export const EDI_FORMAT = "EduERP-EDI/1";

/** Build a message from a document: PO → ORDERS, SO → ORDRSP, delivery → DESADV, invoice → INVOIC. */
export function exportMessage(S, docType, id) {
  const company = { name: S.setting("company_name"), student_id: S.setting("student_id") };
  let msg;
  if (docType === "purchase_order") {
    const o = must(S.get("SELECT o.*, p.name AS partner FROM purchase_order o JOIN partner p ON p.id = o.vendor_id WHERE o.id = ?", [id]), "Purchase order");
    const lines = S.all("SELECT p.code AS product_code, p.name AS product_name, l.qty, l.unit_price / 100.0 AS unit_price FROM purchase_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [id]);
    msg = { msg_type: "ORDERS", reference: o.number, date: S.today(), to: o.partner, expected_date: o.expected_date, lines };
  } else if (docType === "sale_order") {
    const o = must(S.get("SELECT o.*, p.name AS partner FROM sale_order o JOIN partner p ON p.id = o.partner_id WHERE o.id = ?", [id]), "Sales order");
    const lines = S.all("SELECT p.code AS product_code, p.name AS product_name, l.qty, l.unit_price / 100.0 AS unit_price FROM sale_line l JOIN product p ON p.id = l.product_id WHERE l.order_id = ?", [id]);
    msg = { msg_type: "ORDRSP", reference: o.number, date: S.today(), to: o.partner, commitment_date: o.commitment_date, lines };
  } else if (docType === "picking") {
    const k = must(S.get("SELECT k.*, p.name AS partner FROM picking k LEFT JOIN partner p ON p.id = k.partner_id WHERE k.id = ?", [id]), "Transfer");
    const lines = S.all("SELECT p.code AS product_code, p.name AS product_name, m.done_qty AS qty FROM move m JOIN product p ON p.id = m.product_id WHERE m.picking_id = ?", [id]);
    msg = { msg_type: "DESADV", reference: k.number, date: k.done_date || S.today(), to: k.partner, lines };
  } else if (docType === "invoice") {
    const i = must(S.get("SELECT i.*, p.name AS partner FROM invoice i JOIN partner p ON p.id = i.partner_id WHERE i.id = ?", [id]), "Invoice");
    const lines = S.all("SELECT p.code AS product_code, p.name AS product_name, l.qty, l.unit_price / 100.0 AS unit_price FROM invoice_line l JOIN product p ON p.id = l.product_id WHERE l.invoice_id = ?", [id]);
    msg = { msg_type: "INVOIC", reference: i.number, date: i.invoice_date, due_date: i.due_date, to: i.partner, total: i.amount_total / 100, lines };
  } else throw new UserError(t("This document cannot be sent"));
  const full = { format: EDI_FORMAT, from: company, ...msg };
  S.tx(() => {
    S.insert("edi_message", { direction: "out", msg_type: full.msg_type, doc_type: docType, doc_id: id, counterpart: full.to, payload_json: JSON.stringify(full), ts_virtual: S.today() });
    logEvent(S, { command: "ediSend", doc_type: docType, doc_id: id, doc_number: full.reference, message: `${full.msg_type} message ${full.reference} exported for ${full.to}`, tables: { write: ["edi_message"] } });
  });
  return full;
}

/** Receive a message. ORDERS (a customer's purchase order) → a quotation in this company. */
export function importMessage(S, msg) {
  if (!msg || msg.format !== EDI_FORMAT) throw new UserError(t("This file is not an EduERP document message"));
  return S.tx(() => {
    S.insert("edi_message", { direction: "in", msg_type: msg.msg_type, counterpart: msg.from?.name, payload_json: JSON.stringify(msg), ts_virtual: S.today() });
    if (msg.msg_type !== "ORDERS") {
      logEvent(S, { command: "ediReceive", message: `${msg.msg_type} ${msg.reference} received from ${msg.from?.name} (stored in the inbox)`, tables: { write: ["edi_message"] } });
      return { type: msg.msg_type, quotation: null };
    }
    const missing = msg.lines.filter((l) => !S.get("SELECT 1 FROM product WHERE code = ?", [l.product_code]));
    if (missing.length) {
      throw new UserError(t("Unknown product codes: {codes}. Both companies must use the same product codes (agree on a catalogue — master data alignment between partners).", { codes: missing.map((m) => m.product_code).join(", ") }));
    }
    let cust = S.all("SELECT * FROM partner WHERE is_customer = 1").find((p) => norm(p.name) === norm(msg.from.name));
    let custId = cust?.id;
    if (!custId) {
      const n = (S.val("SELECT COUNT(*) FROM partner WHERE code LIKE 'EDI%'") || 0) + 1;
      custId = savePartner(S, { code: `EDI${String(n).padStart(3, "0")}`, name: msg.from.name, is_customer: 1, segment: "EDI partner", lifecycle_stage: "prospect", source: "edi" });
    }
    const qid = createQuotation(S, {
      partner_id: custId, origin: "edi",
      lines: msg.lines.map((l) => ({ product_id: S.val("SELECT id FROM product WHERE code = ?", [l.product_code]), qty: l.qty })),
    });
    S.update("sale_order", qid, { note: `Customer reference ${msg.reference}` });
    logEvent(S, { command: "ediReceive", doc_type: "sale_order", doc_id: qid, message: `ORDERS ${msg.reference} from ${msg.from.name} imported as a quotation`, tables: { write: ["edi_message", "sale_order", "sale_line"] } });
    return { type: "ORDERS", quotation: qid };
  });
}
