/* Course pages: labs, incidents, checkpoints + decision log + deliverable,
 * under the hood (ACID, hash chain, EDI exchange), settings. */
import { h, act, notify, formDialog, confirmBox, download } from "../dom.js?v=dev";
import { t, tr, getLang } from "../../core/i18n.js?v=dev";
import { fmtDate, fmtMoney } from "../../core/util.js?v=dev";
import * as D from "../../domain/index.js?v=dev";
import { vs } from "../ctx.js?v=dev";
import { controlPanel, btn, listView, badge, section, kpiTile, sel } from "../components.js?v=dev";
import { loadLabs, openLab } from "../labpanel.js?v=dev";
import { flowSvg } from "../flowsvg.js?v=dev";
import { pickFileInput } from "../files.js?v=dev";

// ── labs ─────────────────────────────────────────────────────────────────
export function labsPage(ctx) {
  const S = ctx.S;
  const box = h("div", { class: "wcards three", data: { tour: "labs-list" } }, h("p", { class: "muted" }, t("Loading labs…")));
  loadLabs().then((labs) => {
    box.replaceChildren(...labs.map((lab) => {
      const done = D.labProgress(S, lab.id);
      const n = lab.steps.length, k = lab.steps.filter((s) => done.has(s.id)).length;
      return h("div", { class: "wcard", data: { tour: `lab-${lab.id}` } },
        h("h3", null, tr(lab.title)), h("p", { class: "small muted" }, tr(lab.summary || lab.intro)),
        h("div", { class: "progress" }, h("div", { style: { width: `${(100 * k) / n}%` } })), h("p", { class: "small" }, t("{k} of {n} steps", { k, n })),
        h("div", { class: "row" }, btn(k ? (k === n ? t("Review") : t("Continue")) : t("Start"), () => openLab(ctx, lab.id), { primary: k < n, tour: `btn-open-${lab.id}` }),
          k ? btn(t("Reset"), async () => { if (await confirmBox(t("Reset the progress of this lab? (Your company data is not changed.)"))) act(() => D.resetLab(S, lab.id)); }, { small: true }) : null));
    }));
  }).catch((e) => box.replaceChildren(h("div", { class: "alert error" }, t("Could not load the labs: {m}", { m: e.message }))));
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Guided labs") }] }),
    h("p", { class: "muted" }, t("Each lab opens in the panel on the right and guides you step by step in your own company. Steps tick themselves when the app sees you did them.")),
    box);
}

// ── incidents ────────────────────────────────────────────────────────────
export function incidents(ctx) {
  const S = ctx.S;
  const list = D.challengeList(S);
  const drafts = vs("ch.drafts", {});
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Incidents") }] }),
    h("p", { class: "muted" }, t("Incidents are events applied to your own company (your products, suppliers and customers). Apply the one your instructor announces, observe the effects, then answer the questions here: answers are saved in your company file.")),
    list.map((c) => section(null, h("div", { class: "incident", data: { tour: `incident-${c.id}` } },
      h("h3", null, tr(c.title), " ", c.applied ? badge("done", t("applied {d}", { d: fmtDate(c.row.applied_on) })) : null),
      h("p", null, c.story_text),
      !c.applied ? btn(t("Apply this incident"), async () => {
        if (await confirmBox(t("Apply \"{t}\" to your company? It changes your data (that is the point) and cannot be undone.", { t: tr(c.title) }), { ok: t("Apply") }))
          act(() => { D.applyChallenge(S, c.id); notify(t("Incident applied. Look at Behind the scenes 🔍 to see what changed."), "warn", 8000); });
      }, { primary: true, tour: `btn-apply-${c.id}` }) : h("div", { class: "questions" }, c.questions.map((q) => {
        const key = `${c.row.id}.${q.id}`;
        const val = drafts[key] ?? c.answers[q.id] ?? "";
        const saved = c.answers[q.id] !== undefined && c.answers[q.id] === val;
        return h("div", { class: "q" }, h("p", null, h("b", null, q.id.toUpperCase(), ". "), tr(q.q)),
          h("textarea", { rows: 3, value: val, "aria-label": q.id, data: { tour: `answer-${c.id}-${q.id}` }, on: { input: (e) => { drafts[key] = e.target.value; } } }),
          h("div", { class: "row" }, btn(t("Save answer"), () => act(() => { const v = (drafts[key] ?? val).trim(); if (!v) { notify(t("Write an answer first."), "error"); return; } D.saveChallengeAnswer(S, c.row.id, q.id, v); delete drafts[key]; notify(t("Answer saved"), "success"); }), { small: true, tour: `save-${c.id}-${q.id}` }),
            saved ? h("span", { class: "ok small" }, "✓ ", t("saved")) : null));
      }))))));
}

// ── checkpoints, decision log, deliverable ───────────────────────────────
export function deliverablePage(ctx) {
  const S = ctx.S;
  const cps = D.checkpoints(S);
  const chain = D.verifyChain(S);
  const gen = () => act(() => {
    const first = S.get("SELECT id, number FROM sale_order WHERE state = 'sale' ORDER BY id LIMIT 1");
    let svg = "", title = "";
    if (first) { const g = D.flowGraph(S, { type: "sale_order", id: first.id }); svg = flowSvg(g, { links: false }); title = first.number; }
    const html = D.deliverableHTML(S, { flowSvg: svg, flowTitle: title });
    download(html, `${String(S.setting("student_id") || "company")}_deliverable.html`, "text/html");
    notify(t("Deliverable downloaded. Hand it in with your .eduerp file (open it in the browser and print to PDF if asked)."), "success", 8000);
  });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Checkpoints & delivery") }], buttons: [btn(t("Generate deliverable"), gen, { primary: true, tour: "btn-deliverable" }), btn("💾 " + t("Save my file"), () => ctx.saveProject(false), { tour: "btn-save-file" })] }),
    h("p", { class: "muted" }, t("What your instructor checks in your company file, computed live. Hand in the .eduerp file (and the deliverable if asked)."), " ",
      chain.ok ? h("span", { class: "ok" }, "🔗 ", t("Event log intact ({n} events)", { n: chain.total })) : h("b", { class: "neg" }, "⚠ ", t("Event log broken at event {i}", { i: chain.brokenAt }))),
    h("div", { class: "cps" }, cps.map((cp) => h("section", { class: ["section", "cp", cp.complete && "complete"], data: { tour: `cp-${cp.id}` } },
      h("h3", null, cp.complete ? "✅ " : "⬜ ", t(cp.title), h("span", { class: "muted small" }, ` ${cp.done}/${cp.items.length}`)),
      h("ul", { class: "checklist" }, cp.items.map((i) => h("li", { class: i.ok ? "ok" : null }, i.ok ? "✓ " : "· ", t(i.label), i.detail ? h("span", { class: "muted small" }, ` (${i.detail})`) : null)))))));
}

export function decisions(ctx) {
  const S = ctx.S;
  const rows = S.all("SELECT * FROM decision_log ORDER BY id DESC");
  const add = () => formDialog(t("Record a decision"), [
    { key: "topic", label: t("Topic"), type: "select", options: [["supplier choice", t("Supplier choice")], ["replenishment", t("Replenishment (min/max)")], ["pricing", t("Pricing / discount")], ["customer", t("Customer / CRM")], ["incident", t("Incident response")], ["data quality", t("Data quality fix")], ["other", t("Other")]], tour: "dec-topic" },
    { key: "decision", label: t("Decision"), required: true, full: true, tour: "dec-decision", placeholder: t("e.g. Buy chairs from V002 instead of V001") },
    { key: "reason", label: t("Reason (with numbers)"), type: "textarea", required: true, full: true, tour: "dec-reason" },
  ], { tour: "dec-dialog", wide: true, onSubmit: (v) => D.addDecision(S, v) });
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Decision log") }], buttons: [btn(t("New decision"), add, { primary: true, tour: "btn-new-decision" })] }),
    h("p", { class: "muted" }, t("A good decision states what you chose and why, with the numbers you looked at (price, lead time, on-time %, margin…).")),
    listView({ tour: "decisions-list", columns: [{ key: "date", label: t("Date"), fmt: fmtDate }, { key: "topic", label: t("Topic"), text: true, fmt: (v) => t(v) }, { key: "decision", label: t("Decision"), text: true }, { key: "reason", label: t("Reason"), text: true }],
      rows, empty: t("No decision recorded yet.") }));
}

// ── under the hood ───────────────────────────────────────────────────────
export function hoodAcid(ctx) {
  const S = ctx.S;
  const receipts = S.all("SELECT k.id, k.number, p.name FROM picking k LEFT JOIN partner p ON p.id = k.partner_id WHERE k.type = 'in' AND k.state = 'ready' ORDER BY k.id");
  const st = vs("acid", () => ({ pick: receipts[0]?.id || null, res: null }));
  const run = (atomic) => act(() => { st.res = D.crashDemo(S, Number(st.pick), { atomic }); ctx.refresh(); });
  const r = st.res;
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Under the hood") }, { label: t("ACID demo") }] }),
    h("p", null, t("A goods receipt changes three things: the stock, the purchase order's received quantity and the receipt's state. What if the computer crashes in the middle? This demo runs on a copy of your company: your real data is not touched.")),
    !receipts.length ? h("div", { class: "alert info" }, t("You need an open receipt (confirm a purchase order first).")) : h("div", null,
      h("div", { class: "row filters" }, h("label", null, t("Receipt"), " ", sel(receipts.map((k) => [k.id, `${k.number} — ${k.name}`]), st.pick, (v) => { st.pick = Number(v); st.res = null; ctx.refresh(); }, { label: t("Receipt") })),
        btn(t("Crash WITHOUT a transaction"), () => run(false), { danger: true, tour: "acid-no-tx" }), btn(t("Crash INSIDE a transaction"), () => run(true), { primary: true, tour: "acid-tx" })),
      r ? h("div", { class: ["acid-result", r.consistent ? "ok" : "bad"], data: { tour: "acid-result" } },
        h("ol", null, r.steps.map((s) => h("li", { class: `st-${s.status}` }, s.label, s.sql ? h("code", { class: "small" }, " ", s.sql) : null))),
        h("table", { class: "mini" }, h("thead", null, h("tr", null, h("th"), h("th", null, t("Before")), h("th", null, t("After crash")))),
          h("tbody", null, [["on_hand", t("Stock on hand")], ["received_qty", t("PO received quantity")], ["receipt_state", t("Receipt state")]].map(([k, l]) => h("tr", null, h("th", { class: "text" }, `${l} (${r.product})`), h("td", null, String(r.before[k])), h("td", { class: r.before[k] !== r.after[k] ? "accent" : null }, String(r.after[k])))))),
        h("p", null, h("b", null, r.consistent ? "✓ " : "✗ "), r.explanation)) : null),
    section(t("ACID in one line each"), h("ul", null,
      h("li", null, h("b", null, "Atomicity"), " — ", t("all steps of a command happen, or none (every EduERP command runs in one transaction).")),
      h("li", null, h("b", null, "Consistency"), " — ", t("rules hold before and after (foreign keys, CHECK constraints, min ≤ max…).")),
      h("li", null, h("b", null, "Isolation"), " — ", t("two users working at the same time do not see each other's half-done work.")),
      h("li", null, h("b", null, "Durability"), " — ", t("once committed, it survives a crash (here: once you save the file!).")))));
}

export function hoodChain(ctx) {
  const S = ctx.S;
  const chain = D.verifyChain(S);
  const last = S.all("SELECT id, ts_virtual, actor, command, doc_number, prev_hash, hash FROM event_log ORDER BY id DESC LIMIT 12");
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Under the hood") }, { label: t("Hash chain") }] }),
    h("p", null, t("Every event stores the hash (SHA-256) of the previous event: changing an old event, even one character in the SQL console of another tool, breaks every hash after it. This is how auditors (and blockchains) detect tampering.")),
    kpiTile(t("Chain status"), chain.ok ? "✓ " + t("intact") : "✗ " + t("broken"), { sub: chain.ok ? t("{n} events verified", { n: chain.total }) : t("first broken event: #{i}", { i: chain.brokenAt }), tone: chain.ok ? "good" : "bad", tour: "chain-status" }),
    listView({ columns: [{ key: "id", label: "#" }, { key: "ts_virtual", label: t("Date"), fmt: fmtDate }, { key: "actor", label: t("Actor"), text: true, fmt: (v) => t(v) }, { key: "command", label: t("Command"), text: true }, { key: "doc_number", label: t("Document"), text: true },
      { key: "prev_hash", label: "prev_hash", text: true, fmt: (v) => h("code", { class: "small" }, (v || "—").slice(0, 12)) }, { key: "hash", label: "hash", text: true, fmt: (v) => h("code", { class: "small" }, (v || "").slice(0, 12)) }], rows: last }),
    h("p", { class: "muted small" }, t("Try it: open your .eduerp file in DB Browser for SQLite, change a message in event_log, save, reopen it here.")));
}

export function hoodEdi(ctx) {
  const S = ctx.S;
  const docs = [
    ...S.all("SELECT 'purchase_order' AS type, id, number, state FROM purchase_order WHERE state IN ('rfq','sent','purchase') ORDER BY id DESC LIMIT 30"),
    ...S.all("SELECT 'sale_order' AS type, id, number, state FROM sale_order WHERE state = 'sale' ORDER BY id DESC LIMIT 20"),
    ...S.all("SELECT 'picking' AS type, id, number, state FROM picking WHERE state = 'done' ORDER BY id DESC LIMIT 20"),
    ...S.all("SELECT 'invoice' AS type, id, number, state FROM invoice WHERE state = 'posted' ORDER BY id DESC LIMIT 20"),
  ];
  const pick = vs("edi.pick", docs[0] ? `${docs[0].type}:${docs[0].id}` : "");
  const inbox = S.all("SELECT * FROM edi_message ORDER BY id DESC LIMIT 30");
  const send = () => act(() => {
    const [type, id] = pick.split(":");
    const msg = D.exportMessage(S, type, Number(id));
    download(JSON.stringify(msg, null, 2), `${msg.msg_type}_${msg.reference.replace(/\W+/g, "-")}.json`, "application/json");
    notify(t("Message exported: send the file to your partner team."), "success");
  });
  const receive = async () => {
    const f = await pickFileInput(".json,application/json");
    if (!f) return;
    const text = await f.text();
    act(() => {
      let msg;
      try { msg = JSON.parse(text); } catch (e) { msg = null; }
      const r = D.importMessage(S, msg);
      if (r.quotation) { notify(t("Purchase order received: quotation created."), "success"); location.hash = `#/sales/order/${r.quotation}`; }
      else notify(t("{t} message stored in the inbox.", { t: r.type }), "success");
    });
  };
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Under the hood") }, { label: t("Team exchange (EDI)") }] }),
    h("p", null, t("Companies exchange documents electronically (EDI / e-invoicing): your purchase order becomes your partner's sales order without anybody retyping it. Export a document as a message file and send it to another team; import the one they send you.")),
    h("div", { class: "wcards" },
      h("div", { class: "wcard" }, h("h3", null, "📤 ", t("Send")), docs.length ? [sel(docs.map((d) => [`${d.type}:${d.id}`, `${d.number} (${t(d.state)})`]), pick, (v) => { ctx.view["edi.pick"] = v; }, { label: t("Document"), tour: "edi-doc" }), " ", btn(t("Export message"), send, { primary: true, tour: "edi-send" })] : h("p", { class: "muted" }, t("No document to send yet."))),
      h("div", { class: "wcard" }, h("h3", null, "📥 ", t("Receive")), h("p", { class: "small muted" }, t("An ORDERS message (a customer's purchase order) becomes a quotation. Product codes must match yours.")), btn(t("Import a message…"), receive, { tour: "edi-receive" }))),
    section(t("Messages"), listView({ columns: [{ key: "ts_virtual", label: t("Date"), fmt: fmtDate }, { key: "direction", label: t("Direction"), text: true, fmt: (v) => (v === "out" ? "📤 " + t("sent") : "📥 " + t("received")) }, { key: "msg_type", label: t("Type"), text: true }, { key: "counterpart", label: t("Partner"), text: true }],
      rows: inbox, empty: t("No message yet.") })));
}

// ── settings ─────────────────────────────────────────────────────────────
export function settings(ctx) {
  const S = ctx.S;
  const c = D.companyInfo(S);
  const st = vs("settings", () => ({ company_name: c.company_name, student_name: c.student_name, invoice_policy: c.invoice_policy, promise_days: c.promise_days, clv_years: S.setting("clv_years", "3") }));
  const field = (k, label, attrs = {}) => h("label", { class: "fd" }, h("span", null, label), attrs.options
    ? h("select", { on: { change: (e) => { st[k] = e.target.value; } } }, attrs.options.map(([v, l]) => h("option", { value: v, selected: String(st[k]) === v }, l)))
    : h("input", { type: attrs.type || "text", value: st[k] ?? "", min: attrs.min, data: { tour: `set-${k}` }, on: { input: (e) => { st[k] = e.target.value; } } }), attrs.help ? h("small", { class: "muted" }, attrs.help) : null);
  return h("div", null,
    controlPanel({ crumbs: [{ label: t("Settings") }], buttons: [btn(t("Save"), () => act(() => { D.updateCompany(S, st); delete ctx.view.settings; notify(t("Settings saved"), "success"); }), { primary: true, tour: "btn-save-settings" })] }),
    h("div", { class: "sheet" }, h("div", { class: "sheet-body" }, h("div", { class: "form-grid" },
      field("company_name", t("Company name")),
      h("label", { class: "fd" }, h("span", null, t("Student ID")), h("input", { type: "text", value: c.student_id, disabled: true }), h("small", { class: "muted" }, t("Fixed: it identifies your company (seed of your data)."))),
      field("student_name", t("Your name")),
      h("label", { class: "fd" }, h("span", null, t("Industry")), h("input", { type: "text", value: tr(D.PACKS[c.industry]?.label) || c.industry || "—", disabled: true })),
      field("invoice_policy", t("Invoicing policy"), { options: [["delivered", t("Delivered quantities")], ["ordered", t("Ordered quantities")]], help: t("What a customer invoice takes from the sales order.") }),
      field("promise_days", t("Delivery promise (days after order)"), { type: "number", min: 0, help: t("Commitment date = order date + this. OTIF is measured against it.") }),
      field("clv_years", t("Expected customer lifetime (years, for CLV)"), { type: "number", min: 1 }),
      h("label", { class: "fd" }, h("span", null, t("Start date / virtual date")), h("input", { type: "text", value: `${fmtDate(c.start_date)} → ${fmtDate(c.virtual_date)}`, disabled: true }))))),
    section(t("About this file"), h("ul", { class: "small" },
      h("li", null, t("App version {v}, schema {s}", { v: S.setting("app_version"), s: S.setting("schema_version") })),
      h("li", null, t("Phase: {p} · weeks simulated: {w}", { p: t(c.phase), w: c.weeks_simulated })),
      h("li", null, t("Created: {d}", { d: new Date(S.setting("created_real")).toLocaleString() })))),
    section(t("Danger zone"), h("p", { class: "small muted" }, t("To start over, close this company (⋯ menu) and create it again with the same student ID: you get the same data. Your current file is not deleted.")),
      btn(t("Close this company"), () => ctx.closeCompany(), { danger: true })));
}
