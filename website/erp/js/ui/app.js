/* EduERP app shell: boot, router, top bar, side panels, file menu. */
import { Store, loadSQL } from "../core/store.js?v=dev";
import { t, setLang, getLang, LANGS } from "../core/i18n.js?v=dev";
import { fmtDate } from "../core/util.js?v=dev";
import * as D from "../domain/index.js?v=dev";
import { h, act, notify, modal, confirmBox, formDialog, download, dialogOpen } from "./dom.js?v=dev";
import { ctx } from "./ctx.js?v=dev";
import { idbGet, idbPut, idbDelete, pickProjectFile, writeHandle, saveAs, suggestedName, canWriteFiles } from "./files.js?v=dev";
import { behindPanel } from "./behind.js?v=dev";
import { labPanel, afterRenderLab } from "./labpanel.js?v=dev";
import { ROUTES } from "./routes.js?v=dev";
import { welcome } from "./views/home.js?v=dev";

const WASM = new URL("../../../shared/vendor/sql-wasm.wasm", import.meta.url).href;

export const APPS = [
  { id: "crm", icon: "🤝", label: "CRM", href: "#/crm", menu: [["Pipeline", "#/crm"], ["Opportunities", "#/crm/list"], ["Customers", "#/crm/customers"], ["Dashboard", "#/crm/dashboard"]] },
  { id: "sales", icon: "🧾", label: "Sales", href: "#/sales", menu: [["Quotations", "#/sales?filter=quotations"], ["Sales orders", "#/sales?filter=orders"], ["All", "#/sales"], ["Dashboard", "#/sales/dashboard"]] },
  { id: "inventory", icon: "📦", label: "Inventory", href: "#/inventory", menu: [["Overview", "#/inventory"], ["Deliveries", "#/inventory/transfers?type=out"], ["Receipts", "#/inventory/transfers?type=in"], ["Replenishment", "#/inventory/replenishment"], ["Physical inventory", "#/inventory/count"], ["Reorder rules", "#/inventory/rules"], ["Dashboard", "#/inventory/dashboard"]] },
  { id: "purchase", icon: "🛒", label: "Purchase", href: "#/purchase", menu: [["Orders", "#/purchase"], ["Vendors", "#/purchase/vendors"], ["Vendor prices", "#/purchase/prices"], ["Compare vendors", "#/purchase/compare"], ["Kraljic matrix", "#/purchase/kraljic"], ["Scorecard", "#/purchase/scorecard"], ["Dashboard", "#/purchase/dashboard"]] },
  { id: "invoicing", icon: "💰", label: "Invoicing", href: "#/invoicing", menu: [["Customer invoices", "#/invoicing"], ["Vendor bills", "#/invoicing/bills"], ["Payments", "#/invoicing/payments"], ["Three-way match", "#/invoicing/match"]] },
  { id: "contacts", icon: "👥", label: "Contacts", href: "#/contacts", menu: [["All", "#/contacts"], ["Customers", "#/contacts?type=customer"], ["Vendors", "#/contacts?type=vendor"]] },
  { id: "products", icon: "🏷️", label: "Products", href: "#/products", menu: [["Products", "#/products"], ["Data quality", "#/products/quality"]] },
  { id: "kpi", icon: "📊", label: "KPIs", href: "#/kpi", menu: [["KPI panel", "#/kpi"], ["Reports", "#/reports"], ["Export", "#/reports/export"]] },
  { id: "flow", icon: "🔀", label: "Flow", href: "#/flow", menu: [] },
  { id: "sql", icon: "🗄️", label: "Database", href: "#/sql/tables", menu: [["Tables", "#/sql/tables"], ["SQL console", "#/sql"]] },
  { id: "import", icon: "📥", label: "Import", href: "#/import", menu: [["Raw data & templates", "#/import"], ["History", "#/import/history"]] },
  { id: "labs", icon: "🎓", label: "Labs", href: "#/labs", menu: [] },
  { id: "incidents", icon: "⚡", label: "Incidents", href: "#/incidents", menu: [] },
  { id: "deliverable", icon: "✅", label: "Checkpoints", href: "#/deliverable", menu: [["Checkpoints & delivery", "#/deliverable"], ["Decision log", "#/deliverable/decisions"]] },
  { id: "hood", icon: "🔧", label: "Under the hood", href: "#/hood", menu: [["ACID demo", "#/hood"], ["Hash chain", "#/hood/chain"], ["Team exchange (EDI)", "#/hood/edi"]] },
  { id: "settings", icon: "⚙️", label: "Settings", href: "#/settings", menu: [] },
];
const APP_OF = (path) => {
  const first = path.split("/")[1] || "";
  if (first === "reports") return APPS.find((a) => a.id === "kpi");
  return APPS.find((a) => a.id === first) || null;
};

// ── routing ──────────────────────────────────────────────────────────────
function parseHash() {
  const raw = decodeURIComponent(location.hash.replace(/^#/, "")) || "/";
  const [path, qs] = raw.split("?");
  const query = Object.fromEntries(new URLSearchParams(qs || ""));
  return { path: path || "/", parts: path.split("/").filter(Boolean), query };
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}
ctx.refresh = scheduleRender;

/** The shared site toggle (ui.js) labels itself in English; relabel it in Spanish. */
function themeLabel() {
  const b = document.getElementById("theme-toggle");
  if (!b) return;
  const dark = window.MG && MG.theme ? MG.theme.current() === "dark" : false;
  const es = getLang() === "es";
  b.textContent = dark ? (es ? "☀️ Claro" : "☀️ Light") : (es ? "🌙 Oscuro" : "🌙 Dark");
  b.setAttribute("aria-label", es ? (dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro") : (dark ? "Switch to light mode" : "Switch to dark mode"));
  b.title = b.getAttribute("aria-label");
}

function render() {
  themeLabel();
  ctx.route = parseHash();
  const main = document.getElementById("main");
  const scroll = window.scrollY;
  const sameRoute = main.dataset.route === location.hash;
  ctx.doc = null;
  renderTop();
  let view;
  if (!ctx.S) view = welcome(ctx);
  else {
    const hit = ROUTES.find(([re]) => re.test(ctx.route.path));
    try {
      view = hit ? hit[1](ctx, ctx.route.path.match(hit[0]), ctx.route.query) : h("div", { class: "empty" }, t("Page not found."), " ", h("a", { href: "#/" }, t("Home")));
    } catch (e) {
      console.error(e);
      view = h("div", { class: "alert error" }, t("This page could not be shown: {m}", { m: e.message }));
    }
  }
  const keep = sameRoute ? focusKey(main) : null;
  main.replaceChildren(view);
  main.dataset.route = location.hash;
  if (sameRoute) window.scrollTo(0, scroll);
  if (keep) restoreFocus(main, keep);
  renderPanels();
  afterRenderLab(ctx);
  document.title = ctx.S ? `${ctx.S.setting("company_name")} — EduERP` : "EduERP — teaching ERP";
}

/* A re-render replaces every element: keep the focus (and the caret) in the
 * text field the user is typing in, e.g. a search box that filters on input. */
function focusKey(root) {
  const el = document.activeElement;
  if (!el || !root.contains(el) || !/^(INPUT|TEXTAREA)$/.test(el.tagName)) return null;
  const attr = el.dataset.tour ? `[data-tour="${CSS.escape(el.dataset.tour)}"]` : el.id ? `#${CSS.escape(el.id)}`
    : el.getAttribute("aria-label") ? `[aria-label="${CSS.escape(el.getAttribute("aria-label"))}"]` : el.classList.contains("cp-search") ? ".cp-search" : null;
  if (!attr) return null;
  let start = null, end = null;
  try { start = el.selectionStart; end = el.selectionEnd; } catch (e) { /* not a text input */ }
  return { sel: `${el.tagName.toLowerCase()}${attr}`, start, end };
}
function restoreFocus(root, { sel, start, end }) {
  const found = root.querySelectorAll(sel);
  if (found.length !== 1) return;
  found[0].focus({ preventScroll: true });
  if (start !== null) try { found[0].setSelectionRange(start, end); } catch (e) { /* not a text input */ }
}

function renderPanels() {
  const behind = document.getElementById("side-behind");
  const lab = document.getElementById("side-lab");
  behind.hidden = !ctx.S || !ctx.panels.behind;
  lab.hidden = !ctx.S || !ctx.panels.lab;
  if (!behind.hidden) behind.replaceChildren(behindPanel(ctx.S, ctx.doc));
  if (!lab.hidden) lab.replaceChildren(labPanel(ctx));
  document.body.classList.toggle("with-side", !behind.hidden || !lab.hidden);
}

// ── top bar ──────────────────────────────────────────────────────────────
function renderTop() {
  const left = document.getElementById("top-left");
  const right = document.getElementById("top-right");
  const S = ctx.S;
  const app = APP_OF(ctx.route.path);
  left.replaceChildren(...[
    h("a", { href: "#/", class: "grid-btn", title: t("All apps"), "aria-label": t("All apps"), data: { tour: "nav-home" } }, "▦"),
    h("a", { href: app ? app.href : "#/", class: "app-name" }, app ? `${app.icon} ${t(app.label)}` : "EduERP"),
    S && app && app.menu.length ? h("nav", { class: "app-menu", "aria-label": t("App menu") }, app.menu.map(([label, href]) => {
      const active = location.hash === href || (href.split("?")[0] === location.hash.split("?")[0] && !href.includes("?") && !app.menu.some(([, h2]) => h2 === location.hash));
      return h("a", { href, class: active ? "active" : null, data: { tour: `menu-${app.id}-${label.toLowerCase().replace(/[^a-z]+/g, "-")}` } }, t(label));
    })) : null].filter(Boolean));
  if (!S) { right.replaceChildren(langSelect()); return; }
  right.replaceChildren(
    h("div", { class: "clock", title: t("Virtual date of your company") },
      h("span", { class: "clock-date", data: { tour: "clock" } }, "📅 ", fmtDate(S.today())),
      h("button", { class: "btn small", data: { tour: "btn-advance-day" }, title: t("Advance the clock 1 day (receipts arrive, events happen)"), on: { click: () => advance(1) } }, t("+1 day")),
      h("button", { class: "btn small", data: { tour: "btn-advance-week" }, on: { click: () => advance(7) } }, t("+1 week")),
      h("button", { class: "btn small", data: { tour: "btn-simulate" }, title: t("Simulate weeks of business: customer orders, deliveries, receipts, invoices, payments"), on: { click: simulateDialog } }, "⏩ ", t("Simulate"))),
    h("button", { class: ["icon-btn", ctx.panels.lab && "active"], data: { tour: "btn-lab" }, title: t("Guided lab"), "aria-pressed": String(ctx.panels.lab), on: { click: () => { ctx.panels.lab = !ctx.panels.lab; if (ctx.panels.lab) ctx.panels.behind = false; scheduleRender(); } } }, "🎓"),
    h("button", { class: ["icon-btn", ctx.panels.behind && "active"], data: { tour: "btn-behind" }, title: t("Behind the scenes (event log)"), "aria-pressed": String(ctx.panels.behind), on: { click: () => { ctx.panels.behind = !ctx.panels.behind; if (ctx.panels.behind) ctx.panels.lab = false; scheduleRender(); } } }, "🔍"),
    h("button", { class: ["btn small", ctx.dirty && "primary"], data: { tour: "btn-save" }, title: ctx.fileName ? t("Save to {f}", { f: ctx.fileName }) : t("Save the project file"), on: { click: () => saveProject(false) } }, "💾 ", t("Save"), ctx.dirty ? " •" : ""),
    fileMenu(),
    langSelect());
}

function langSelect() {
  return h("select", { class: "lang", "aria-label": t("Language"), on: { change: (e) => { setLang(e.target.value); localStorage.setItem("erp-lang", e.target.value); document.documentElement.lang = e.target.value; scheduleRender(); } } },
    Object.entries(LANGS).map(([k, v]) => h("option", { value: k, selected: k === getLang() }, v)));
}

function fileMenu() {
  const wrap = h("div", { class: "menu-wrap" });
  const list = h("div", { class: "menu-list", hidden: true, role: "menu" },
    item("📂 " + t("Open a project file…"), openProject, "file-open"),
    item("💾 " + t("Save as…"), () => saveProject(true), "file-saveas"),
    item("⬇️ " + t("Download a copy"), () => { download(ctx.S.export(), suggestedName(ctx.S)); }, "file-download"),
    h("hr"),
    item("🆕 " + t("Close this company (start another)"), closeCompany, "file-close"));
  function item(label, fn, tour) { return h("button", { type: "button", role: "menuitem", data: { tour }, on: { click: () => { list.hidden = true; act(fn); } } }, label); }
  const b = h("button", { class: "icon-btn", "aria-haspopup": "menu", title: t("File"), data: { tour: "btn-file" }, on: { click: (e) => { e.stopPropagation(); list.hidden = !list.hidden; } } }, "⋯");
  document.addEventListener("click", () => { list.hidden = true; }, { once: true });
  wrap.append(b, list);
  return wrap;
}

// ── clock ────────────────────────────────────────────────────────────────
function advance(days) {
  act(() => {
    const fired = D.advanceDays(ctx.S, days);
    notify(t("Clock advanced to {d}", { d: fmtDate(ctx.S.today()) }), "info", 2500);
    for (const m of fired) notify("⚡ " + m, "warn", 8000);
  });
}

function simulateDialog() {
  const opts = Object.keys(D.SIM_DEFAULTS);
  const labels = {
    demand: "Customers place orders (from their demand profile)", auto_confirm: "Confirm customer orders", auto_deliver: "Ship deliveries when stock is reserved",
    auto_replenish: "Run replenishment (every reorder rule)", auto_confirm_po: "Confirm the RFQs it creates", auto_receive: "Receive goods when the truck arrives (quality check)",
    auto_bill: "Record vendor bills", auto_invoice: "Invoice customers", auto_collect: "Customers pay (after their usual delay)", auto_pay: "Pay vendor bills on their due date (if the three-way match is OK)",
  };
  formDialog(t("Simulate weeks of business"), [
    { key: "weeks", label: t("Number of weeks"), type: "number", value: 4, min: 1, max: 26, required: true, tour: "sim-weeks" },
    ...opts.map((k) => ({ key: k, label: t(labels[k]), type: "checkbox", value: true, full: true })),
  ], {
    okLabel: t("Simulate"), tour: "sim-dialog",
    intro: t("The simulator plays your customers and suppliers. Untick a step to do it yourself. Same company file → same simulation (seeded). Master data can no longer be re-imported after the first simulation."),
    onSubmit: (v) => {
      const o = Object.fromEntries(opts.map((k) => [k, !!v[k]]));
      const fired = D.simulateWeeks(ctx.S, Number(v.weeks), o);
      notify(t("Simulated {w} week(s): now {d}", { w: v.weeks, d: fmtDate(ctx.S.today()) }), "success");
      for (const m of fired) notify("⚡ " + m, "warn", 8000);
      return true;
    },
  });
}

// ── project files ────────────────────────────────────────────────────────
let autosaveTimer = null;
function onStoreChange() {
  ctx.dirty = true;
  scheduleRender();
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosave, 700);
}
async function autosave() {
  if (!ctx.S) return;
  await idbPut("current", { bytes: ctx.S.export(), name: ctx.fileName, company: ctx.S.setting("company_name"), student: ctx.S.setting("student_id"), date: ctx.S.today(), savedAt: new Date().toISOString(), dirty: ctx.dirty });
}

export function openCompany(S, { name = null, handle = null, dirty = false } = {}) {
  if (ctx.S && ctx.S !== S) ctx.S.close();
  ctx.S = S;
  ctx.fileName = name;
  ctx.fileHandle = handle;
  ctx.dirty = dirty;
  ctx.view = {};
  S.onChange(onStoreChange);
  autosave();
  scheduleRender();
}
ctx.openCompany = openCompany;

async function openProject() {
  const f = await pickProjectFile();
  if (!f) return;
  let S;
  try { S = new Store(ctx.SQL, f.bytes); } catch (e) { notify(t("Could not open {f}: {m}", { f: f.name, m: e.message }), "error"); return; }
  openCompany(S, { name: f.name, handle: f.handle });
  notify(t("Opened {f}", { f: f.name }), "success");
  location.hash = "#/";
}

export async function saveProject(as = false) {
  const S = ctx.S;
  const bytes = S.export();
  if (!as && ctx.fileHandle) {
    try {
      await writeHandle(ctx.fileHandle, bytes);
      ctx.dirty = false;
      notify(t("Saved to {f}", { f: ctx.fileName }), "success");
      autosave(); scheduleRender();
      return;
    } catch (e) { console.warn(e); notify(t("Could not write the file ({m}); choose where to save it.", { m: e.message }), "warn"); }
  }
  const res = await saveAs(bytes, ctx.fileName || suggestedName(S), (b, n) => download(b, n));
  if (!res) return;
  ctx.fileHandle = res.handle;
  ctx.fileName = res.name;
  ctx.dirty = false;
  notify(res.method === "file" ? t("Saved to {f}", { f: res.name }) : t("Downloaded {f}. Keep it safe: it is your company (and what you hand in).", { f: res.name }), "success", 7000);
  autosave(); scheduleRender();
}
ctx.saveProject = saveProject;

async function closeCompany() {
  if (ctx.dirty && !(await confirmBox(t("This company has changes not saved to a file. They stay in this browser (Resume), but save a file if you need to hand it in. Close anyway?"), { ok: t("Close company") }))) return;
  ctx.S.close();
  ctx.S = null;
  ctx.fileName = null; ctx.fileHandle = null; ctx.dirty = false; ctx.panels = { behind: false, lab: false };
  location.hash = "#/";
  scheduleRender();
}
ctx.closeCompany = closeCompany;
ctx.forgetAutosave = () => idbDelete("current");

// ── boot ─────────────────────────────────────────────────────────────────
async function boot() {
  let saved = null;
  try { saved = localStorage.getItem("erp-lang"); } catch (e) { /* storage blocked */ }
  setLang(saved || "en"); // English first (course language); Spanish is one click away
  document.documentElement.lang = getLang();
  try {
    ctx.SQL = await loadSQL(WASM);
  } catch (e) {
    document.getElementById("main").replaceChildren(h("div", { class: "alert error" }, t("The database engine could not start: {m}. Use a recent Chrome, Edge, Firefox or Safari.", { m: e.message })));
    return;
  }
  ctx.autosaved = await idbGet("current");
  const params = new URLSearchParams(location.search);
  if (params.get("demo") === "1") {
    const S = new Store(ctx.SQL);
    D.loadDataset(S, D.demoDataset());
    openCompany(S, { dirty: true });
  }
  if (window.MG && MG.theme) MG.theme.onChange(themeLabel);
  window.addEventListener("hashchange", () => { ctx.view.__lastHash = location.hash; scheduleRender(); });
  window.addEventListener("beforeunload", (e) => {
    if (ctx.S && ctx.dirty) { autosave(); e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && ctx.S && !dialogOpen()) { e.preventDefault(); saveProject(false); }
  });
  window.__erp = { ctx, D, Store }; // for tests and curious students (console)
  render();
}
boot();
