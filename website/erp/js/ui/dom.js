/* DOM helpers: element builder, dialogs, notifications, action wrapper. */
import { UserError } from "../core/util.js?v=dev";
import { t } from "../core/i18n.js?v=dev";

/** h("div", {class: "x", on: {click: fn}, data: {tour: "id"}}, child, "text", [more]) */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  let value;
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = Array.isArray(v) ? v.filter(Boolean).join(" ") : v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === "data") for (const [dk, dv] of Object.entries(v)) { if (dv !== null && dv !== undefined) el.dataset[dk] = dv; }
    else if (k === "html") el.innerHTML = v;
    else if (k === "value") value = v; // set as a property, after the children (a textarea or select ignores the attribute)
    else if (k in el && typeof v !== "string" && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, kids);
  if (value !== undefined) el.value = value;
  return el;
}
function append(el, kids) {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ── notifications ────────────────────────────────────────────────────────
export function notify(text, kind = "info", ms = 4500) {
  let stack = document.getElementById("toast-stack");
  if (!stack) {
    stack = h("div", { id: "toast-stack", "aria-live": "polite" });
    document.body.appendChild(stack);
  }
  const el = h("div", { class: `toast toast-${kind}`, role: kind === "error" ? "alert" : "status" }, text);
  stack.appendChild(el);
  setTimeout(() => { el.classList.add("leaving"); setTimeout(() => el.remove(), 350); }, kind === "error" ? Math.max(ms, 7000) : ms);
  return el;
}

/** Run a command: business errors become a red notification instead of a crash. */
export function act(fn, { ok = null } = {}) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") return r.then((v) => { if (ok) notify(ok, "success"); return v; }, onError);
    if (ok) notify(ok, "success");
    return r;
  } catch (e) { return onError(e); }
}
function onError(e) {
  if (e instanceof UserError || e?.name === "UserError") notify(e.message, "error");
  else { console.error(e); notify(t("Unexpected error: {m}", { m: e?.message || e }), "error"); }
  return undefined;
}

// ── dialogs ──────────────────────────────────────────────────────────────
let openDialogs = 0;
/**
 * modal({ title, body, actions: [{ label, primary, danger, onClick }], wide })
 * onClick returning false keeps the dialog open.
 */
export function modal({ title, body, actions = [], wide = false, tour = null, onClose = null }) {
  const back = h("div", { class: "modal-back", role: "presentation" });
  const close = () => { back.remove(); openDialogs--; document.removeEventListener("keydown", onKey); onClose && onClose(); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const box = h("div", { class: ["modal", wide && "wide"], role: "dialog", "aria-modal": "true", "aria-label": title, data: { tour } },
    h("div", { class: "modal-head" }, h("h2", null, title), h("button", { class: "icon-btn", "aria-label": t("Close"), on: { click: close } }, "✕")),
    h("div", { class: "modal-body" }, body),
    actions.length ? h("div", { class: "modal-foot" }, actions.map((a) => h("button", {
      class: ["btn", a.primary && "primary", a.danger && "danger"], type: "button", data: { tour: a.tour },
      on: { click: async () => { const r = await act(() => a.onClick ? a.onClick() : undefined); if (r !== false) close(); } },
    }, a.label))) : null);
  back.appendChild(box);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(back);
  openDialogs++;
  setTimeout(() => (box.querySelector("input, select, textarea, .btn.primary") || box).focus(), 30);
  return { close, box };
}
export const dialogOpen = () => openDialogs > 0;

export function confirmBox(text, { ok = t("OK"), cancel = t("Cancel"), title = t("Please confirm"), danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    modal({
      title, body: h("p", null, text),
      actions: [{ label: cancel, onClick: () => { answered = true; resolve(false); } }, { label: ok, primary: !danger, danger, tour: "dialog-ok", onClick: () => { answered = true; resolve(true); } }],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

/** A small form in a dialog. fields: [{ key, label, type, value, options:[[v,label]], required, help, min, step }] */
export function formDialog(title, fields, { okLabel = t("Save"), intro = null, onSubmit = null, tour = null, wide = false } = {}) {
  return new Promise((resolve) => {
    const inputs = {};
    const body = h("div", { class: "form-grid" }, intro ? h("p", { class: "muted full" }, intro) : null, fields.map((f) => {
      let input;
      if (f.type === "select") {
        input = h("select", { id: `fd-${f.key}`, data: { tour: f.tour } }, (f.options || []).map(([v, l]) => h("option", { value: v, selected: String(v) === String(f.value ?? "") }, l)));
      } else if (f.type === "textarea") {
        input = h("textarea", { id: `fd-${f.key}`, rows: f.rows || 3, data: { tour: f.tour } }, f.value ?? "");
      } else if (f.type === "checkbox") {
        input = h("input", { type: "checkbox", id: `fd-${f.key}`, checked: !!f.value, data: { tour: f.tour } });
      } else {
        input = h("input", { type: f.type || "text", id: `fd-${f.key}`, value: f.value ?? "", min: f.min, max: f.max, step: f.step, placeholder: f.placeholder || "", data: { tour: f.tour }, list: f.list || null });
      }
      inputs[f.key] = input;
      return h("label", { class: ["fd", f.full && "full", f.type === "checkbox" && "fd-check"], for: `fd-${f.key}` },
        h("span", null, f.label, f.required ? h("b", { class: "req" }, " *") : null), input, f.help ? h("small", { class: "muted" }, f.help) : null);
    }));
    let done = false;
    modal({
      title, body, wide, tour,
      actions: [
        { label: t("Cancel"), onClick: () => { done = true; resolve(null); } },
        { label: okLabel, primary: true, tour: "dialog-ok", onClick: () => {
          const vals = {};
          for (const f of fields) {
            const el = inputs[f.key];
            vals[f.key] = f.type === "checkbox" ? el.checked : el.value;
            if (f.required && String(vals[f.key]).trim() === "") { notify(t("{f} is required", { f: f.label }), "error"); el.focus(); return false; }
          }
          if (onSubmit) {
            const r = act(() => onSubmit(vals));
            if (r === undefined || r === false) return false;
            done = true; resolve(r); return true;
          }
          done = true; resolve(vals); return true;
        } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

/** Spotlight an element (guided labs). */
export function spotlight(sel) {
  document.querySelectorAll(".spot").forEach((e) => e.classList.remove("spot"));
  if (!sel) return null;
  const el = document.querySelector(`[data-tour="${sel}"]`);
  if (el) el.classList.add("spot");
  return el;
}

export function download(data, filename, mime = "application/octet-stream") {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: mime }));
  const a = h("a", { href: url, download: filename, style: "display:none" });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
