/* Reading and writing spreadsheets with SheetJS (vendored, global XLSX). */
import { parseCSV } from "../core/util.js?v=dev";

/** { sheetName: array-of-arrays } → xlsx bytes, with readable column widths. */
export function workbookBytes(sheets) {
  const X = globalThis.XLSX;
  const wb = X.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    const ws = X.utils.aoa_to_sheet(aoa);
    const width = Math.max(...aoa.map((r) => r.length));
    if (name === "README") ws["!cols"] = [{ wch: 120 }];
    else ws["!cols"] = Array.from({ length: width }, (_, i) => ({ wch: Math.min(40, Math.max(10, ...aoa.slice(0, 50).map((r) => String(r[i] ?? "").length + 2))) }));
    X.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  }
  return new Uint8Array(X.write(wb, { type: "array", bookType: "xlsx", compression: true }));
}

/** Decode CSV bytes: UTF-8 (with or without BOM); fall back to Windows-1252 (Excel "CSV" on Windows). */
export function decodeText(buf) {
  const bytes = new Uint8Array(buf);
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  if (!utf8.includes("�")) return utf8;
  try { return new TextDecoder("windows-1252").decode(bytes); } catch (e) { return utf8; }
}

/** File → { sheetName: array-of-arrays }. */
export async function readSpreadsheet(file) {
  const buf = await file.arrayBuffer();
  if (/\.(csv|txt)$/i.test(file.name)) return { [file.name.replace(/\.[^.]+$/, "")]: parseCSV(decodeText(buf)) };
  const X = globalThis.XLSX;
  const wb = X.read(new Uint8Array(buf), { type: "array", cellDates: true });
  const out = {};
  for (const name of wb.SheetNames) out[name] = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
  return out;
}
