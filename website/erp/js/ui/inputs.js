/* Inline inputs for forms: each one saves through a command when it
 * changes (like an ERP form that saves as you go). */
import { h, act } from "./dom.js?v=dev";
import { toCents, fromCents } from "../core/util.js?v=dev";
import { ctx } from "./ctx.js?v=dev";

/** Save, then redraw (so a refused value snaps back). */
const save = (fn) => { act(fn); ctx.refresh(); };

export function textIn(value, onSave, { tour = null, placeholder = "", disabled = false, label = null, cls = "in" } = {}) {
  return h("input", { type: "text", class: cls, value: value ?? "", placeholder, disabled, "aria-label": label, data: { tour }, on: { change: (e) => save(() => onSave(e.target.value.trim())) } });
}
export function numIn(value, onSave, { tour = null, step = "any", min = null, max = null, disabled = false, label = null, cls = "in num" } = {}) {
  return h("input", { type: "number", class: cls, value: value ?? "", step, min, max, disabled, "aria-label": label, data: { tour }, on: { change: (e) => save(() => onSave(e.target.value === "" ? null : Number(e.target.value))) } });
}
/** Money shown in pesos, saved in cents. */
export function moneyIn(cents, onSave, opts = {}) {
  return numIn(cents === null || cents === undefined ? "" : fromCents(cents), (v) => onSave(v === null ? null : toCents(v)), { step: "0.01", min: 0, ...opts });
}
export function dateIn(value, onSave, { tour = null, disabled = false, label = null } = {}) {
  return h("input", { type: "date", class: "in", value: value ?? "", disabled, "aria-label": label, data: { tour }, on: { change: (e) => save(() => onSave(e.target.value || null)) } });
}
export function selectIn(options, value, onSave, { tour = null, disabled = false, label = null, cls = "in" } = {}) {
  return h("select", { class: cls, disabled, "aria-label": label, data: { tour }, on: { change: (e) => save(() => onSave(e.target.value)) } },
    options.map(([v, l]) => h("option", { value: v ?? "", selected: String(v ?? "") === String(value ?? "") }, l)));
}
export function checkIn(value, onSave, { tour = null, disabled = false, label = null } = {}) {
  return h("input", { type: "checkbox", checked: !!value, disabled, "aria-label": label, data: { tour }, on: { change: (e) => save(() => onSave(e.target.checked ? 1 : 0)) } });
}
