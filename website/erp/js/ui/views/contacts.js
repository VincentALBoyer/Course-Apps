/* Contacts: customers and vendors (one table, two roles). */
import { h, act, notify } from "../dom.js?v=dev";
import { t } from "../../core/i18n.js?v=dev";
import { fmtMoney, fmtDate, fmtPct, fmtNum } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, importButton, listView, badge, smartButtons, fieldGrid, notebook } from "../components.js?v=dev";
import { textIn, numIn, selectIn, checkIn } from "../inputs.js?v=dev";
import { chatter, dataTab } from "../behind.js?v=dev";

const SEGMENTS = ["Corporate", "SMB", "Government", "Education", "Retail", "Distributor", "Hospitality", "Health"];

export function contactList(ctx, m, q) {
  const S = ctx.S;
  const type = q.type || "";
  const search = vs("ct.search", "");
  const rows = S.all(`SELECT p.* FROM partner p WHERE ${type === "customer" ? "is_customer = 1" : type === "vendor" ? "is_vendor = 1" : "1"} ORDER BY p.active DESC, p.name`)
    .filter((r) => !search || `${r.code} ${r.name} ${r.email || ""} ${r.city || ""}`.toLowerCase().includes(search.toLowerCase()));
  return h("div", null,
    controlPanel({ crumbs: [{ label: type === "customer" ? t("Customers") : type === "vendor" ? t("Vendors") : t("Contacts") }],
      buttons: [btn(t("New"), () => (location.hash = `#/contacts/new?type=${type || "customer"}`), { primary: true, tour: "btn-new-contact" }), importButton(type === "vendor" ? ["suppliers"] : type === "customer" ? ["customers"] : ["customers", "suppliers"])],
      search: { value: search, onInput: (v) => { ctx.view["ct.search"] = v; ctx.refresh(); } } }),
    listView({
      tour: "contacts-list", rowTour: (r) => `contact-${r.code}`, rowClass: (r) => (r.active ? null : "muted"),
      columns: [
        { key: "code", label: t("Code"), text: true }, { key: "name", label: t("Name"), text: true }, { key: "email", label: t("Email"), text: true },
        { key: "phone", label: t("Phone"), text: true }, { key: "city", label: t("City"), text: true },
        { key: "is_customer", label: t("Role"), text: true, fmt: (v, r) => [v ? badge("open", t("Customer")) : null, " ", r.is_vendor ? badge("purchase", t("Vendor")) : null] },
        { key: "source", label: t("Source"), text: true, fmt: (v) => t(v) },
      ],
      rows, onOpen: (r) => (location.hash = `#/contacts/${r.id}`), empty: t("No contact yet. Import your Customers / Suppliers sheets, or click New."),
    }));
}

/** New contact: a plain form, saved in one command. */
export function contactNew(ctx, m, q) {
  const S = ctx.S;
  const isVendor = q.type === "vendor";
  const f = vs(`ct.new.${q.type}`, () => ({ is_customer: isVendor ? 0 : 1, is_vendor: isVendor ? 1 : 0 }));
  const field = (key, label, attrs = {}) => h("label", { class: "fd" }, h("span", null, label, attrs.required ? h("b", { class: "req" }, " *") : null),
    attrs.options ? h("select", { data: { tour: `ct-${key}` }, on: { change: (e) => { f[key] = e.target.value; } } }, attrs.options.map(([v, l]) => h("option", { value: v, selected: String(f[key] ?? "") === String(v) }, l)))
      : h("input", { type: attrs.type || "text", value: f[key] ?? "", placeholder: attrs.placeholder || "", min: attrs.min, max: attrs.max, step: attrs.step, data: { tour: `ct-${key}` }, on: { input: (e) => { f[key] = e.target.value; } } }));
  const save = () => act(() => {
    const data = { ...f };
    for (const k of ["demand_avg_week", "demand_cv", "payment_delay_days", "kraljic_impact", "kraljic_risk", "customer_term_id", "vendor_term_id"]) if (data[k] !== undefined && data[k] !== "") data[k] = Number(data[k]);
    const id = D.savePartner(S, data);
    delete ctx.view[`ct.new.${q.type}`];
    notify(t("Contact saved"), "success");
    location.hash = `#/contacts/${id}`;
  });
  const terms = [["", "—"], ...S.all("SELECT id, name FROM payment_term ORDER BY days").map((x) => [x.id, x.name])];
  const nextCode = (() => {
    const prefix = isVendor ? "V" : "C";
    const n = S.val(`SELECT MAX(CAST(SUBSTR(code, 2) AS INTEGER)) FROM partner WHERE code GLOB '${prefix}[0-9]*'`) || 0;
    return `${prefix}${String(n + 1).padStart(3, "0")}`;
  })();
  if (f.code === undefined) f.code = nextCode;
  return h("div", null,
    controlPanel({ crumbs: [{ label: isVendor ? t("Vendors") : t("Customers"), href: isVendor ? "#/purchase/vendors" : "#/crm/customers" }, { label: t("New") }] }),
    h("div", { class: "sheet" }, h("div", { class: "sheet-body" },
      h("h1", { class: "doc-title" }, isVendor ? t("New vendor") : t("New customer")),
      h("div", { class: "form-grid" },
        field("code", t("Code"), { required: true }), field("name", t("Name"), { required: true }),
        field("email", t("Email"), { type: "email" }), field("phone", t("Phone")), field("city", t("City")), field("rfc", t("RFC (tax id)"), { placeholder: "ABC123456XYZ" }),
        !isVendor ? [
          field("segment", t("Segment"), { options: [["", "—"], ...SEGMENTS.map((s) => [s, s])] }),
          field("demand_avg_week", t("Average quantity per week"), { type: "number", min: 0, step: "any" }),
          field("demand_cv", t("Demand variability (CV, 0–1)"), { type: "number", min: 0, step: "0.05" }),
          field("payment_delay_days", t("Usually pays after (days)"), { type: "number", min: 0 }),
          field("customer_term_id", t("Payment terms"), { options: terms }),
        ] : [
          field("kraljic_impact", t("Profit impact (1–5)"), { type: "number", min: 1, max: 5 }),
          field("kraljic_risk", t("Supply risk (1–5)"), { type: "number", min: 1, max: 5 }),
          field("vendor_term_id", t("Payment terms"), { options: terms }),
        ]),
      h("div", { class: "row" }, btn(t("Save"), save, { primary: true, tour: "btn-save-contact" }), btn(t("Discard"), () => { delete ctx.view[`ct.new.${q.type}`]; history.back(); })))));
}

export function contactForm(ctx, m) {
  const S = ctx.S;
  const id = Number(m[1]);
  const p = S.get("SELECT * FROM partner WHERE id = ?", [id]);
  if (!p) return h("div", { class: "empty" }, t("Contact not found."));
  ctx.doc = { type: "partner", id };
  const sv = (k) => (v) => D.savePartner(S, { [k]: v }, id);
  const terms = [["", "—"], ...S.all("SELECT id, name FROM payment_term ORDER BY days").map((x) => [x.id, x.name])];
  const so = S.get("SELECT COUNT(*) AS n, COALESCE(SUM(l.qty * l.unit_price * (1 - l.discount_pct / 100.0)), 0) AS rev FROM sale_order o JOIN sale_line l ON l.order_id = o.id WHERE o.partner_id = ? AND o.state = 'sale'", [id]);
  const opp = S.val("SELECT COUNT(*) FROM opportunity WHERE partner_id = ?", [id]);
  const po = S.get("SELECT COUNT(*) AS n FROM purchase_order WHERE vendor_id = ? AND state <> 'cancel'", [id]);
  const due = S.get("SELECT COALESCE(SUM(amount_total - amount_paid), 0) AS v FROM invoice WHERE partner_id = ? AND state = 'posted'", [id]);
  const nps = S.all("SELECT n.*, o.number FROM nps_response n JOIN sale_order o ON o.id = n.sale_order_id WHERE n.partner_id = ? ORDER BY n.date DESC", [id]);
  const sc = p.is_vendor ? D.supplierScorecard(S).find((r) => r.id === id) : null;
  const tab = vs(`ct.tab.${id}`, p.is_customer ? "sales" : "purchase");
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Contacts"), href: "#/contacts" }, { label: p.name }] }),
    h("div", { class: "sheet" }, h("div", { class: "sheet-body" },
      smartButtons([
        p.is_customer ? { icon: "🤝", label: t("Opportunities"), value: opp, onClick: () => (location.hash = "#/crm/list") } : null,
        p.is_customer ? { icon: "🧾", label: t("Sales"), value: fmtMoney(so.rev, { decimals: 0 }), onClick: () => (location.hash = `#/sales?partner=${id}`) } : null,
        p.is_vendor ? { icon: "🛒", label: t("Purchases"), value: po.n, onClick: () => (location.hash = "#/purchase") } : null,
        { icon: "💰", label: t("Due"), value: fmtMoney(due.v, { decimals: 0 }), onClick: () => (location.hash = p.is_customer ? "#/invoicing" : "#/invoicing/bills") },
      ]),
      !p.active ? h("div", { class: "ribbon ribbon-lost" }, t("ARCHIVED")) : null,
      h("h1", { class: "doc-title" }, textIn(p.name, sv("name"), { cls: "in title", label: t("Name") })),
      fieldGrid([
        [t("Code"), textIn(p.code, sv("code"), { label: t("Code") })],
        [t("Email"), textIn(p.email, sv("email"), { label: t("Email"), tour: "ct-email" })],
        [t("Phone"), textIn(p.phone, sv("phone"), { label: t("Phone") })],
        [t("City"), textIn(p.city, sv("city"), { label: t("City") })],
        [t("RFC"), textIn(p.rfc, sv("rfc"), { label: "RFC" })],
        [t("Is a customer"), checkIn(p.is_customer, sv("is_customer"), { label: t("Is a customer") })],
        [t("Is a vendor"), checkIn(p.is_vendor, sv("is_vendor"), { label: t("Is a vendor") })],
        [t("Active"), checkIn(p.active, sv("active"), { label: t("Active") })],
        [t("Created"), `${fmtDate(p.created_at) || "—"} · ${t(p.source)}`],
      ]),
      notebook([
        p.is_customer ? { id: "sales", label: t("Sales & CRM"), render: () => h("div", null, fieldGrid([
          [t("Lifecycle"), selectIn(D.LIFECYCLE.map((x) => [x, t({ prospect: "Prospect", active: "Active", at_risk: "At risk", lost: "Lost" }[x])]), p.lifecycle_stage, (v) => D.setLifecycle(S, id, v), { tour: "ct-lifecycle" })],
          [t("Segment"), selectIn([["", "—"], ...SEGMENTS.map((s) => [s, s])], p.segment, sv("segment"))],
          [t("Average quantity per week"), numIn(p.demand_avg_week, sv("demand_avg_week"), { min: 0 })],
          [t("Demand variability (CV)"), numIn(p.demand_cv, sv("demand_cv"), { min: 0, step: "0.05" })],
          [t("Usually pays after (days)"), numIn(p.payment_delay_days, sv("payment_delay_days"), { min: 0 })],
          [t("Payment terms"), selectIn(terms, p.customer_term_id, (v) => D.savePartner(S, { customer_term_id: v ? Number(v) : null }, id))],
        ]), nps.length ? h("div", null, h("h3", null, t("NPS answers")), listView({ columns: [{ key: "date", label: t("Date"), fmt: fmtDate }, { key: "number", label: t("Order"), text: true }, { key: "score", label: t("Score") }, { key: "reason", label: t("Why"), text: true }], rows: nps })) : null) } : null,
        p.is_vendor ? { id: "purchase", label: t("Purchasing (SRM)"), render: () => h("div", null, fieldGrid([
          [t("Profit impact (1–5)"), numIn(p.kraljic_impact, sv("kraljic_impact"), { min: 1, max: 5, step: 1, tour: "ct-impact" })],
          [t("Supply risk (1–5)"), numIn(p.kraljic_risk, sv("kraljic_risk"), { min: 1, max: 5, step: 1, tour: "ct-risk" })],
          [t("Kraljic quadrant"), D.kraljicQuadrant(p) ? badge(D.kraljicQuadrant(p)) : "—"],
          [t("Payment terms"), selectIn(terms, p.vendor_term_id, (v) => D.savePartner(S, { vendor_term_id: v ? Number(v) : null }, id))],
          sc ? [t("On time"), fmtPct(sc.on_time_pct)] : null, sc ? [t("Defect rate"), fmtPct(sc.defect_rate)] : null,
          sc ? [t("Average lead time"), sc.avg_lead_time === null ? "—" : `${fmtNum(sc.avg_lead_time, 1)} d`] : null,
        ]), h("h3", null, t("Prices")), listView({ columns: [{ key: "code", label: t("Product"), text: true }, { key: "price", label: t("Price"), fmt: (v) => fmtMoney(v) }, { key: "min_qty", label: t("Min qty") }, { key: "lead_time_days", label: t("Lead time (days)") }],
          rows: S.all("SELECT vp.*, p.code FROM vendor_price vp JOIN product p ON p.id = vp.product_id WHERE vp.vendor_id = ? ORDER BY p.code", [id]), empty: t("No price yet.") })) } : null,
        { id: "data", label: t("Data"), render: () => dataTab(S, "partner", id) },
      ].filter(Boolean), tab, (x) => { ctx.view[`ct.tab.${id}`] = x; ctx.refresh(); })),
      chatter(S, "partner", id)));
}
