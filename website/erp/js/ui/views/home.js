/* Welcome screen (no company open) and the home dashboard (app grid,
 * today's to-do counters, checkpoint progress). */
import { h, act, notify, confirmBox } from "../dom.js?v=dev";
import { t, tr } from "../../core/i18n.js?v=dev";
import { fmtDate, fmtMoney } from "../../core/util.js?v=dev";
import { Store } from "../../core/store.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { kpiTile, btn } from "../components.js?v=dev";
import { pickProjectFile } from "../files.js?v=dev";

export function welcome(ctx) {
  const saved = ctx.autosaved;
  const industry = h("select", { id: "w-industry", data: { tour: "w-industry" } }, D.PACK_IDS.map((id) => h("option", { value: id }, tr(D.PACKS[id].label))));
  const sid = h("input", { id: "w-sid", type: "text", placeholder: "A01234567", autocomplete: "off", data: { tour: "w-sid" } });
  const sname = h("input", { id: "w-sname", type: "text", placeholder: t("First and last name"), data: { tour: "w-sname" } });
  const start = h("select", { id: "w-start", data: { tour: "w-start" } },
    h("option", { value: "0" }, t("Empty company — I import my workbooks (Session 1)")),
    h("option", { value: "1" }, t("Catch-up: CRM set-up done (start of Session 2)")),
    h("option", { value: "2" }, t("Catch-up: CRM + SRM done (start of Session 3)")),
    h("option", { value: "3" }, t("Catch-up: set-up complete (start of Session 4)")));
  const create = () => act(() => {
    const id = sid.value.trim();
    if (!id) { notify(t("Enter your student ID: it makes your company unique."), "error"); sid.focus(); return; }
    const ds = D.generateCompany(industry.value, id, { studentName: sname.value.trim() });
    const S = new Store(ctx.SQL);
    const n = Number(start.value);
    if (n === 0) D.initCompany(S, { name: ds.company.name, industry: ds.company.industry, student_id: ds.company.student_id, student_name: sname.value.trim(), start_date: ds.company.start_date, seed: ds.company.seed });
    else {
      D.loadDataset(S, { ...ds, company: { ...ds.company, student_name: sname.value.trim() } }, { parts: ["crm", "srm", "erp"].slice(0, n) });
    }
    ctx.openCompany(S, { dirty: true });
    location.hash = n === 0 ? "#/import/workbooks" : "#/";
    notify(t("Welcome to {c}!", { c: ds.company.name }), "success");
  });
  const openFile = async () => {
    const f = await pickProjectFile();
    if (!f) return;
    act(() => { ctx.openCompany(new Store(ctx.SQL, f.bytes), { name: f.name, handle: f.handle }); location.hash = "#/"; notify(t("Opened {f}", { f: f.name }), "success"); });
  };
  const resume = () => act(() => { ctx.openCompany(new Store(ctx.SQL, saved.bytes), { name: saved.name, dirty: !!saved.dirty }); location.hash = "#/"; });
  const demo = () => act(() => { const S = new Store(ctx.SQL); D.loadDataset(S, D.demoDataset()); ctx.openCompany(S, { dirty: true }); location.hash = "#/"; });

  return h("div", { class: "welcome" },
    h("section", { class: "hero" },
      h("h1", null, "🏭 EduERP"),
      h("p", { class: "lead" }, t("A small but real ERP that runs entirely in your browser. You build and run your own company: CRM, sales, inventory, purchasing and invoicing in one database — and you can see every hand-off between modules.")),
      h("p", { class: "muted" }, t("Nothing is sent to a server. Your company is one file (.eduerp) that you save on your computer."))),
    h("div", { class: "wcards" },
      h("div", { class: "wcard primary", data: { tour: "w-new" } },
        h("h2", null, "🚀 ", t("Start my company")),
        h("label", { class: "fd" }, h("span", null, t("Industry")), industry),
        h("label", { class: "fd" }, h("span", null, t("Student ID (matrícula)"), h("b", { class: "req" }, " *")), sid),
        h("label", { class: "fd" }, h("span", null, t("Your name")), sname),
        h("label", { class: "fd" }, h("span", null, t("Start from")), start),
        h("p", { class: "small muted" }, t("Same industry + same ID → same company. Your instructor can rebuild it if you lose your file.")),
        btn(t("Create my company"), create, { primary: true, tour: "w-create" })),
      h("div", { class: "wcol" },
        saved ? h("div", { class: "wcard", data: { tour: "w-resume" } },
          h("h2", null, "↩️ ", t("Resume")),
          h("p", null, h("b", null, saved.company || "—"), " · ", saved.student || "", " · ", t("virtual date"), " ", fmtDate(saved.date)),
          h("p", { class: "small muted" }, t("Last change in this browser: {d}", { d: new Date(saved.savedAt).toLocaleString() }), saved.dirty ? [" · ", h("b", null, t("not saved to a file yet"))] : null),
          h("div", { class: "row" }, btn(t("Resume"), resume, { primary: true, tour: "w-resume-btn" }), btn(t("Forget"), async () => { if (await confirmBox(t("Forget the company kept in this browser? (Files you saved are not affected.)"), { danger: true, ok: t("Forget") })) { await ctx.forgetAutosave(); ctx.autosaved = null; ctx.refresh(); } }, { small: true }))) : null,
        h("div", { class: "wcard" },
          h("h2", null, "📂 ", t("Open a project file")),
          h("p", { class: "small muted" }, t("A .eduerp file you saved before, or one your instructor gave you.")),
          btn(t("Open…"), openFile, { tour: "w-open" })),
        h("div", { class: "wcard" },
          h("h2", null, "🪑 ", t("Explore the demo company")),
          h("p", { class: "small muted" }, t("Muebles Norte SA, an office furniture distributor in Monterrey: 8 customers, 5 suppliers, 10 products, ready to run.")),
          btn(t("Open the demo"), demo, { tour: "w-demo" })))),
    h("p", { class: "muted small center" },
      h("a", { href: "guide.html" }, "📘 ", t("Student set-up guide (Windows & macOS)")), " · ",
      h("a", { href: "../" }, t("← All course apps")), " · ",
      t("UI inspired by common ERP patterns (Odoo, SAP Fiori, Dynamics 365)."), " EduERP © 2026 Vincent Boyer, CC BY-NC-SA 4.0."));
}

export function home(ctx) {
  const S = ctx.S;
  const c = D.companyInfo(S);
  const n = D.homeCounters(S);
  const repl = D.replenishmentList(S).length;
  const cps = D.checkpoints(S);
  const appsTiles = [
    ["crm", "🤝", "CRM", "#/crm"], ["sales", "🧾", "Sales", "#/sales"], ["inventory", "📦", "Inventory", "#/inventory"], ["purchase", "🛒", "Purchase", "#/purchase"],
    ["invoicing", "💰", "Invoicing", "#/invoicing"], ["contacts", "👥", "Contacts", "#/contacts"], ["products", "🏷️", "Products", "#/products"], ["kpi", "📊", "KPIs", "#/kpi"],
    ["flow", "🔀", "Flow", "#/flow"], ["sql", "🗄️", "SQL", "#/sql"], ["import", "📥", "Import", "#/import"], ["labs", "🎓", "Labs", "#/labs"],
    ["incidents", "⚡", "Incidents", "#/incidents"], ["deliverable", "✅", "Checkpoints", "#/deliverable"], ["hood", "🔧", "Under the hood", "#/hood"], ["settings", "⚙️", "Settings", "#/settings"],
  ];
  const empty = !S.get("SELECT 1 FROM product") && !S.get("SELECT 1 FROM partner");
  return h("div", { class: "home" },
    h("div", { class: "home-head" },
      h("div", null, h("h1", null, c.company_name), h("p", { class: "muted" }, [tr(D.PACKS[c.industry]?.label) || c.industry, c.student_id && `${t("Student")} ${c.student_id}`, c.student_name, `${t("Virtual date")} ${fmtDate(c.virtual_date)}`, Number(c.weeks_simulated) ? t("{w} week(s) simulated", { w: c.weeks_simulated }) : null].filter(Boolean).join(" · "))),
      ctx.fileName ? h("span", { class: "muted small" }, "💾 ", ctx.fileName, ctx.dirty ? ` (${t("unsaved changes")})` : "") : h("span", { class: "muted small" }, t("Not saved to a file yet — use 💾 Save."))),
    empty ? h("div", { class: "alert info" }, t("Your company is empty. Start with Session 1: "), h("a", { href: "#/import/workbooks", data: { tour: "home-workbooks" } }, t("download your setup workbooks and import them")), t(" — or open the guided lab 🎓.")) : null,
    h("nav", { class: "appgrid", "aria-label": t("Apps") }, appsTiles.map(([id, icon, label, href]) => h("a", { href, class: "app-tile", data: { tour: `app-${id}` } }, h("span", { class: "app-icon", "aria-hidden": "true" }, icon), h("span", null, t(label))))),
    h("h2", null, t("To do")),
    h("div", { class: "tiles" },
      kpiTile(t("Open pipeline"), fmtMoney(n.pipeline.v, { decimals: 0 }), { sub: t("{n} opportunities", { n: n.pipeline.n }), onClick: () => (location.hash = "#/crm") }),
      kpiTile(t("Quotations"), n.quotations, { onClick: () => (location.hash = "#/sales?filter=quotations") }),
      kpiTile(t("Deliveries to process"), n.to_deliver, { sub: n.late_deliveries ? t("{n} late", { n: n.late_deliveries }) : null, tone: n.late_deliveries ? "bad" : null, onClick: () => (location.hash = "#/inventory/transfers?type=out") }),
      kpiTile(t("Out of stock"), n.stockouts, { tone: n.stockouts ? "warn" : null, onClick: () => (location.hash = "#/inventory") }),
      kpiTile(t("To replenish"), repl, { tone: repl ? "warn" : null, onClick: () => (location.hash = "#/inventory/replenishment") }),
      kpiTile(t("RFQs to confirm"), n.rfqs, { onClick: () => (location.hash = "#/purchase") }),
      kpiTile(t("Receipts arrived"), n.receipts_arrived, { sub: t("{n} expected", { n: n.receipts_open }), tone: n.receipts_arrived ? "warn" : null, onClick: () => (location.hash = "#/inventory/transfers?type=in") }),
      kpiTile(t("Unpaid invoices"), fmtMoney(n.unpaid_invoices.v, { decimals: 0 }), { sub: n.overdue_invoices ? t("{n} overdue", { n: n.overdue_invoices }) : t("{n} invoices", { n: n.unpaid_invoices.n }), onClick: () => (location.hash = "#/invoicing") }),
      kpiTile(t("Bills to pay"), fmtMoney(n.bills_to_pay.v, { decimals: 0 }), { sub: t("{n} bills", { n: n.bills_to_pay.n }), onClick: () => (location.hash = "#/invoicing/bills") }),
      kpiTile(t("Draft invoices / bills"), n.drafts, { onClick: () => (location.hash = "#/invoicing") })),
    h("h2", null, t("Course progress")),
    h("div", { class: "cp-progress" }, cps.map((cp) => h("a", { href: "#/deliverable", class: ["cpbar", cp.complete && "done"] },
      h("span", null, t(cp.title)), h("div", { class: "progress" }, h("div", { style: { width: `${(100 * cp.done) / cp.items.length}%` } })), h("small", null, `${cp.done}/${cp.items.length}`)))));
}
