/* Invoicing: customer invoices, vendor bills (three-way match before
 * payment), payments, match overview. */
import { h, act, notify, formDialog, confirmBox } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtNum, toCents } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, badge, statusBar, smartButtons, fieldGrid, notebook, glossaryTip } from "../components.js?v=dev";
import { numIn, moneyIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";
import { matchTable } from "./purchase.js?v=dev";

export function invoiceList(ctx, type) {
  const S = ctx.S;
  const f = vs(`inv.f.${type}`, "");
  const today = S.today();
  const where = ["i.type = ?"];
  if (f === "draft") where.push("i.state = 'draft'");
  if (f === "unpaid") where.push("i.state = 'posted' AND i.payment_state <> 'paid'");
  if (f === "overdue") where.push(`i.state = 'posted' AND i.payment_state <> 'paid' AND i.due_date < '${today}'`);
  const rows = S.all(`SELECT i.*, p.name AS partner_name,
      CASE i.origin_type WHEN 'sale_order' THEN (SELECT number FROM sale_order WHERE id = i.origin_id) WHEN 'purchase_order' THEN (SELECT number FROM purchase_order WHERE id = i.origin_id) END AS origin_number
    FROM invoice i JOIN partner p ON p.id = i.partner_id WHERE ${where.join(" AND ")} ORDER BY i.id DESC`, [type]);
  const out = type === "out";
  return h("div", null,
    controlPanel({ crumbs: [{ label: out ? t("Customer invoices") : t("Vendor bills") }], buttons: [glossaryTip(out ? "invoice_out" : "invoice_in")],
      extra: h("div", { class: "chips" }, [["", t("All")], ["draft", t("Draft")], ["unpaid", t("Not paid")], ["overdue", t("Overdue")]].map(([k, l]) => h("button", { class: ["chip", f === k && "active"], on: { click: () => { ctx.view[`inv.f.${type}`] = k; ctx.refresh(); } } }, l))) }),
    out ? null : h("p", { class: "muted small" }, t("Bills are created from a purchase order (Create bill), after the goods are received.")),
    listView({
      tour: out ? "invoices-list" : "bills-list", rowTour: (r) => `inv-${r.id}`,
      columns: [
        { key: "number", label: t("Number"), text: true, fmt: (v, r) => v || h("i", { class: "muted" }, t("Draft #{id}", { id: r.id })) },
        { key: "partner_name", label: out ? t("Customer") : t("Vendor"), text: true }, { key: "origin_number", label: t("Source"), text: true },
        { key: "invoice_date", label: t("Date"), fmt: fmtDate },
        { key: "due_date", label: t("Due date"), fmt: (v, r) => h("span", { class: r.state === "posted" && r.payment_state !== "paid" && v < today ? "neg" : null }, fmtDate(v)) },
        { key: "amount_total", label: t("Total"), fmt: (v) => fmtMoney(v), sum: (rs) => fmtMoney(rs.filter((r) => r.state !== "cancel").reduce((s, r) => s + r.amount_total, 0)) },
        { key: "amount_paid", label: t("Amount due"), fmt: (v, r) => (r.state === "posted" ? fmtMoney(r.amount_total - v) : ""), sum: (rs) => fmtMoney(rs.filter((r) => r.state === "posted").reduce((s, r) => s + r.amount_total - r.amount_paid, 0)) },
        { key: "state", label: t("Status"), fmt: (v) => badge(v) },
        { key: "payment_state", label: t("Payment"), fmt: (v, r) => (r.state === "posted" ? badge(v) : "") },
      ],
      rows, onOpen: (r) => (location.hash = `#/invoicing/invoice/${r.id}`),
      empty: out ? t("No invoice yet. Invoices are created from a delivered sales order (Create invoice).") : t("No vendor bill yet."),
    }));
}

export function invoiceForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const inv = D.invoiceDetail(S, id);
  ctx.doc = { type: "invoice", id };
  const out = inv.type === "out";
  const draft = inv.state === "draft";
  const pay = async () => {
    const blocked = !out && inv.match && !inv.match.ok;
    const fields = [
      { key: "amount", label: t("Amount (MXN)"), type: "number", step: "0.01", min: 0, value: (inv.residual / 100).toFixed(2), tour: "pay-amount" },
      { key: "date", label: t("Payment date"), type: "date", value: S.today() },
    ];
    if (blocked) fields.push({ key: "override_reason", label: t("Reason to pay despite the mismatch (goes to the decision log)"), type: "textarea", full: true, tour: "pay-override" });
    const r = await formDialog(out ? t("Register a customer payment") : t("Pay this bill"), fields, {
      okLabel: t("Create payment"), tour: "pay-dialog",
      intro: blocked ? t("⚠ The three-way match failed: {i}. Best practice: reverse the bill and ask the vendor for a corrected one. Paying anyway requires a written reason.", { i: inv.match.issues.join("; ") }) : null,
      onSubmit: (v) => D.registerPayment(S, id, { amount: toCents(v.amount), date: v.date || null, override_reason: v.override_reason?.trim() || null }),
    });
    if (r) notify(t("Payment registered."), "success");
  };
  const reverse = async () => {
    const v = await formDialog(t("Reverse this bill (credit note)"), [{ key: "reason", label: t("Reason"), value: inv.match?.ok === false ? t("Three-way match failed") : "", required: true, full: true }],
      { okLabel: t("Reverse"), onSubmit: (x) => { D.reverseBill(S, id, x.reason); return true; } });
    if (v) notify(t("Bill reversed. Create a corrected bill from the purchase order."), "success", 7000);
  };
  const states = [{ key: "draft", label: "Draft" }, { key: "posted", label: "Posted" }];
  if (inv.state === "cancel") states.push({ key: "cancel", label: "Cancelled" });
  const originHref = inv.origin_type === "sale_order" ? `#/sales/order/${inv.origin_id}` : inv.origin_type === "purchase_order" ? `#/purchase/order/${inv.origin_id}` : null;
  const tab = vs(`inv.tab.${id}`, "lines");
  return h("div", null,
    controlPanel({ crumbs: [{ label: out ? t("Customer invoices") : t("Vendor bills"), href: out ? "#/invoicing" : "#/invoicing/bills" }, { label: inv.number || t("Draft #{id}", { id }) }], buttons: [glossaryTip(out ? "invoice_out" : "invoice_in")] }),
    h("div", { class: "sheet" },
      statusBar({
        actions: [
          draft ? btn(t("Confirm"), () => act(() => D.postInvoice(S, id), { ok: out ? t("Invoice posted") : t("Bill posted") }), { primary: true, tour: "btn-post" }) : null,
          inv.state === "posted" && inv.payment_state !== "paid" ? btn(out ? t("Register payment") : t("Pay"), pay, { primary: true, tour: "btn-register-payment" }) : null,
          !out && inv.state === "posted" && inv.amount_paid === 0 ? btn(t("Reverse"), reverse, { tour: "btn-reverse-bill", danger: inv.match && !inv.match.ok }) : null,
          draft ? btn(t("Cancel"), async () => { if (await confirmBox(t("Cancel this draft?"), { danger: true, ok: t("Cancel draft") })) act(() => D.cancelInvoice(S, id)); }) : null,
        ],
        states, current: inv.state,
      }),
      h("div", { class: "sheet-body" },
        smartButtons([originHref ? { icon: out ? "🧾" : "🛒", label: t("Source"), value: inv.origin_number, onClick: () => (location.hash = originHref) } : null,
          inv.payments.length ? { icon: "💳", label: t("Payments"), value: inv.payments.length, onClick: () => (location.hash = "#/invoicing/payments") } : null]),
        inv.state === "posted" ? h("div", { class: `ribbon ribbon-${inv.payment_state}` }, t(inv.payment_state === "paid" ? "PAID" : inv.payment_state === "partial" ? "PARTIAL" : "NOT PAID")) : null,
        h("h1", { class: "doc-title" }, inv.number || h("span", { class: "muted" }, out ? t("Draft invoice") : t("Draft bill"))),
        !out && inv.match && !inv.match.ok ? h("div", { class: "alert error", data: { tour: "match-alert" } }, h("b", null, t("Three-way match failed: ")), inv.match.issues.join("; "), ". ", t("Payment is blocked."), " ", glossaryTip("three_way")) : null,
        inv.overdue ? h("div", { class: "alert warn" }, t("Overdue since {d}.", { d: fmtDate(inv.due_date) })) : null,
        fieldGrid([
          [out ? t("Customer") : t("Vendor"), h("a", { href: `#/contacts/${inv.partner_id}` }, inv.partner_name)],
          [t("Invoice date"), fmtDate(inv.invoice_date) || h("span", { class: "muted" }, t("set when confirmed"))],
          [t("Due date"), fmtDate(inv.due_date) || "—"],
          [t("Source document"), inv.origin_number || "—"],
          inv.state === "posted" ? [t("Amount due"), h("b", null, fmtMoney(inv.residual))] : null,
        ]),
        notebook([
          { id: "lines", label: t("Invoice lines"), render: () => h("div", null,
            h("div", { class: "table-wrap" }, h("table", { class: "lines", data: { tour: "inv-lines" } },
              h("thead", null, h("tr", null, h("th", { class: "text" }, t("Product")), h("th", null, t("Quantity")), h("th", null, t("Unit price")), h("th", null, t("IVA %")), h("th", null, t("Subtotal")))),
              h("tbody", null, inv.lines.map((l) => h("tr", null,
                h("td", { class: "text" }, h("b", null, `[${l.code}] `), l.name),
                h("td", null, draft ? numIn(l.qty, (v) => D.updateInvoiceLine(S, l.id, { qty: v }), { min: 0, label: t("Quantity"), tour: `inv-qty-${l.code}` }) : fmtNum(l.qty, 2)),
                h("td", null, draft ? moneyIn(l.unit_price, (v) => D.updateInvoiceLine(S, l.id, { unit_price: v }), { label: t("Unit price"), tour: `inv-price-${l.code}` }) : fmtMoney(l.unit_price)),
                h("td", null, fmtNum(l.tax_pct, 0)), h("td", null, fmtMoney(l.subtotal))))))),
            h("div", { class: "totals" },
              h("div", null, h("span", null, t("Untaxed amount")), h("b", null, fmtMoney(inv.amount_untaxed))),
              h("div", null, h("span", null, t("IVA")), h("b", null, fmtMoney(inv.amount_tax))),
              h("div", { class: "grand" }, h("span", null, t("Total")), h("b", null, fmtMoney(inv.amount_total))),
              inv.amount_paid ? h("div", null, h("span", null, t("Paid")), h("b", null, "− " + fmtMoney(inv.amount_paid))) : null,
              inv.state === "posted" ? h("div", { class: "grand" }, h("span", null, t("Amount due")), h("b", null, fmtMoney(inv.residual))) : null),
            draft && !out ? h("p", { class: "muted small" }, t("Type the quantities and prices printed on the vendor's bill. If they differ from the PO or the receipt, the three-way match will block the payment.")) : null) },
          !out && inv.origin_type === "purchase_order" ? { id: "match", label: t("Three-way match"), tour: "tab-bill-match", render: () => matchTable(S, inv.origin_id) } : null,
          inv.payments.length ? { id: "payments", label: t("Payments"), render: () => listView({ columns: [{ key: "number", label: t("Number"), text: true }, { key: "date", label: t("Date"), fmt: fmtDate }, { key: "amount", label: t("Amount"), fmt: (v) => fmtMoney(v) }], rows: inv.payments }) } : null,
          { id: "data", label: t("Data"), render: () => dataTab(S, "invoice", id) },
        ].filter(Boolean), tab, (x) => { ctx.view[`inv.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "invoice", id)));
}

export function payments(ctx) {
  const S = ctx.S;
  const rows = S.all(`SELECT pay.*, i.number AS inv_number, i.type, i.id AS invoice_id, p.name AS partner_name, i.due_date FROM payment pay JOIN invoice i ON i.id = pay.invoice_id JOIN partner p ON p.id = i.partner_id ORDER BY pay.date DESC, pay.id DESC`);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Payments") }], buttons: [glossaryTip("payment")] }),
    listView({
      columns: [
        { key: "number", label: t("Number"), text: true }, { key: "date", label: t("Date"), fmt: fmtDate },
        { key: "type", label: t("Type"), text: true, fmt: (v) => (v === "out" ? t("Customer payment (in)") : t("Vendor payment (out)")) },
        { key: "partner_name", label: t("Contact"), text: true }, { key: "inv_number", label: t("Invoice"), text: true },
        { key: "due_date", label: t("Due date"), fmt: (v, r) => h("span", { class: r.date > v ? "neg" : null }, fmtDate(v)) },
        { key: "amount", label: t("Amount"), fmt: (v, r) => h("span", { class: r.type === "out" ? "ok" : "neg" }, (r.type === "out" ? "+" : "−") + fmtMoney(v)) },
      ],
      rows, onOpen: (r) => (location.hash = `#/invoicing/invoice/${r.invoice_id}`), empty: t("No payment yet."),
    }));
}

export function matchOverview(ctx) {
  const S = ctx.S;
  const pos = S.all("SELECT o.id, o.number, v.name AS vendor FROM purchase_order o JOIN partner v ON v.id = o.vendor_id WHERE o.state = 'purchase' ORDER BY o.id DESC");
  const rows = pos.map((p) => { const m = D.threeWayMatch(S, p.id); return { ...p, ok: m.ok, pct: m.match_pct, status: !m.ok ? "mismatch" : m.rows.every((r) => r.status === "match") ? "match" : "to_bill_match" }; });
  const decisions = S.all("SELECT * FROM decision_log WHERE topic LIKE '%match%' OR topic LIKE '%reversed%' ORDER BY id DESC");
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Three-way match") }], buttons: [glossaryTip("three_way")] }),
    listView({
      tour: "match-overview",
      columns: [{ key: "number", label: t("Purchase order"), text: true }, { key: "vendor", label: t("Vendor"), text: true },
        { key: "pct", label: t("Lines matched"), fmt: (v) => (v === null ? "—" : `${Math.round(v * 100)}%`) }, { key: "status", label: t("Status"), fmt: (v) => badge(v) }],
      rows, onOpen: (r) => { ctx.view[`po.tab.${r.id}`] = "match"; location.hash = `#/purchase/order/${r.id}`; }, empty: t("No confirmed purchase order yet."),
    }),
    decisions.length ? h("div", null, h("h3", null, t("Decisions (overrides and reversals)")), listView({ columns: [{ key: "date", label: t("Date"), fmt: fmtDate }, { key: "decision", label: t("Decision"), text: true }, { key: "reason", label: t("Reason"), text: true }], rows: decisions })) : null);
}
