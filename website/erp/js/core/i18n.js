/* Translation: English text is the key, Spanish lives in i18n_es.js.
 * t("Confirm") → "Confirmar" when the language is "es"; any missing
 * entry falls back to English. Variables: t("Row {n}", {n: 3}). */
import { ES } from "./i18n_es.js?v=dev";
import { setDateLocale } from "./util.js?v=dev";

let lang = "en";
export const LANGS = { en: "English", es: "Español" };

export function setLang(l) { lang = l === "es" ? "es" : "en"; setDateLocale(lang); }
export function getLang() { return lang; }

export function t(text, vars) {
  let s = lang === "es" && ES[text] !== undefined ? ES[text] : text;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
  return s;
}
/** Pick from a {en, es} object (lab and challenge files). */
export function tr(obj) {
  if (obj === null || obj === undefined) return "";
  if (typeof obj === "string") return t(obj);
  return obj[lang] ?? obj.en ?? "";
}
