/* Guided-lab side panel: the steps of the open lab, each checked on the
 * database (or the screen) after every render; "Show me" spotlights the
 * button or field to use. Lab content lives in labs/*.json (en + es). */
import { h, act, notify, spotlight } from "./dom.js?v=dev";
import { t, tr } from "../core/i18n.js?v=dev";
import * as D from "../domain/index.js?v=dev";

const LAB_BASE = new URL("../../labs/", import.meta.url);
let cache = null;

export async function loadLabs() {
  if (cache) return cache;
  const index = await (await fetch(new URL("index.json?v=dev", LAB_BASE), { cache: "no-cache" })).json();
  cache = await Promise.all(index.labs.map(async (f) => (await fetch(new URL(`${f}?v=dev`, LAB_BASE), { cache: "no-cache" })).json()));
  return cache;
}

export async function openLab(ctx, labId) {
  const labs = await loadLabs();
  ctx.lab = labs.find((l) => l.id === labId) || null;
  ctx.panels.lab = !!ctx.lab;
  ctx.panels.behind = false;
  try { localStorage.setItem("erp-lab", labId); } catch (e) { /* ignore */ }
  ctx.refresh();
}

function currentStep(ctx, done) {
  return ctx.lab.steps.find((s) => !done.has(s.id)) || null;
}

export function labPanel(ctx) {
  const S = ctx.S;
  if (!ctx.lab) {
    const box = h("div", { class: "side-inner" }, h("h2", null, "🎓 ", t("Guided labs")), h("p", { class: "muted" }, t("Loading…")));
    loadLabs().then((labs) => {
      let last = null;
      try { last = localStorage.getItem("erp-lab"); } catch (e) { /* ignore */ }
      box.replaceChildren(h("h2", null, "🎓 ", t("Guided labs")), h("p", { class: "muted small" }, t("Choose a lab:")),
        h("ul", { class: "lab-pick" }, labs.map((l) => {
          const done = D.labProgress(S, l.id);
          return h("li", null, h("button", { class: ["linkish", l.id === last && "strong"], data: { tour: `pick-${l.id}` }, on: { click: () => openLab(ctx, l.id) } }, tr(l.title)), h("span", { class: "muted small" }, ` ${l.steps.filter((s) => done.has(s.id)).length}/${l.steps.length}`));
        })));
    }).catch((e) => box.append(h("div", { class: "alert error" }, e.message)));
    return box;
  }
  const lab = ctx.lab;
  const vars = D.labVars(S, lab);
  const done = D.labProgress(S, lab.id);
  const cur = currentStep(ctx, done);
  const k = lab.steps.filter((s) => done.has(s.id)).length;
  return h("div", { class: "side-inner lab", data: { tour: "lab-panel" } },
    h("div", { class: "lab-head" }, h("button", { class: "linkish small", on: { click: () => { ctx.lab = null; ctx.refresh(); } } }, "← ", t("All labs")),
      h("h2", null, tr(lab.title)), h("div", { class: "progress" }, h("div", { style: { width: `${(100 * k) / lab.steps.length}%` } })), h("p", { class: "small muted" }, t("{k} of {n} steps", { k, n: lab.steps.length }))),
    k === 0 && lab.intro ? h("p", { class: "lab-intro" }, D.fillVars(tr(lab.intro), vars)) : null,
    h("ol", { class: "lab-steps" }, lab.steps.map((s) => {
      const isDone = done.has(s.id);
      const isCur = cur && s.id === cur.id;
      return h("li", { class: [isDone && "done", isCur && "current"], data: { tour: `step-${s.id}` } },
        h("div", { class: "step-title" }, isDone ? "✓ " : "", D.fillVars(tr(s.title), vars)),
        isCur ? h("div", { class: "step-body" },
          h("p", { html: md(D.fillVars(tr(s.text), vars)) }),
          s.why ? h("p", { class: "small why-text" }, "💡 ", D.fillVars(tr(s.why), vars)) : null,
          h("div", { class: "row" },
            s.route ? btn2(t("Take me there"), () => { location.hash = s.route; }) : null,
            s.tour ? btn2(t("Show me"), () => { const el = spotlight(s.tour); if (el) el.scrollIntoView({ block: "center", behavior: "smooth" }); else notify(t("Open the right screen first."), "info"); }) : null,
            s.check?.manual ? btn2(t("Done"), () => act(() => D.markStep(S, lab.id, s.id)), true) : null),
          s.hint ? h("details", { class: "small" }, h("summary", null, t("Hint")), h("p", { html: md(D.fillVars(tr(s.hint), vars)) })) : null) : null);
    })),
    !cur ? h("div", { class: "alert success" }, "🎉 ", tr(lab.outro) || t("Lab complete! Save your file (💾).")) : null);
}
const btn2 = (label, fn, primary = false) => h("button", { type: "button", class: ["btn", "small", primary && "primary"], on: { click: fn } }, label);

/** Tiny markdown: **bold**, `code`, line breaks. Text comes from our own lab files. */
function md(s) {
  const e = String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  return e.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>").replace(/\n/g, "<br>");
}

let lastSpot = null;
/** After each render: tick steps whose check passes and spotlight the current step's target. */
export function afterRenderLab(ctx) {
  if (!ctx.S || !ctx.lab || !ctx.panels.lab) { if (lastSpot) { spotlight(null); lastSpot = null; } return; }
  const newly = D.updateLab(ctx.S, ctx.lab, { route: location.hash || "#/" });
  if (newly.length) {
    const titles = ctx.lab.steps.filter((s) => newly.includes(s.id)).map((s) => tr(s.title));
    notify("✓ " + titles.join(" · "), "success", 3000);
    return; // the write triggers another render
  }
  const done = D.labProgress(ctx.S, ctx.lab.id);
  const cur = currentStep(ctx, done);
  const target = cur && cur.tour && cur.autospot !== false ? cur.tour : null;
  requestAnimationFrame(() => { spotlight(target); lastSpot = target; });
}
