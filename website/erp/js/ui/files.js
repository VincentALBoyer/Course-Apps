/* Project files (*.eduerp = the SQLite database) and autosave.
 * Chrome / Edge: File System Access API, so Save writes back to the same
 * file. Safari / Firefox: Open = upload, Save = download a new copy.
 * Autosave to IndexedDB after every change, as a safety net. */
import { norm } from "../core/util.js?v=dev";

const DB_NAME = "eduerp";
const STORE = "autosave";

function idb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error("IndexedDB not available"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((resolve, reject) => {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => reject(r.error);
    });
  } catch (e) { console.warn("autosave unavailable", e); return null; }
}
export async function idbPut(key, value) {
  try {
    const db = await idb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) { console.warn("autosave failed", e); return false; }
}
export async function idbDelete(key) {
  try {
    const db = await idb();
    await new Promise((resolve) => { const tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).delete(key); tx.oncomplete = resolve; tx.onerror = resolve; });
  } catch (e) { /* ignore */ }
}

export const canWriteFiles = () => typeof globalThis.showSaveFilePicker === "function";
export const canOpenHandle = () => typeof globalThis.showOpenFilePicker === "function";

export function suggestedName(S) {
  const id = (S.setting("student_id") || "").replace(/[^\w-]/g, "");
  const company = norm(S.setting("company_name") || "company").replace(/ /g, "-").slice(0, 30) || "company";
  return `${id ? id + "-" : ""}${company}.eduerp`;
}

const PICKER_TYPES = [{ description: "EduERP project (SQLite)", accept: { "application/octet-stream": [".eduerp", ".sqlite", ".db"] } }];

/** Ask for a project file. Returns { bytes, name, handle } or null if cancelled. */
export async function pickProjectFile() {
  if (canOpenHandle()) {
    try {
      const [handle] = await showOpenFilePicker({ types: PICKER_TYPES, excludeAcceptAllOption: false, multiple: false });
      const file = await handle.getFile();
      return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, handle };
    } catch (e) {
      if (e.name === "AbortError") return null;
      console.warn("showOpenFilePicker failed, falling back", e);
    }
  }
  const file = await pickFileInput(""); // no "accept": Safari greys out unknown extensions
  if (!file) return null;
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, handle: null };
}

/** Classic <input type=file>. Resolves with a File or null. */
export function pickFileInput(accept = "", { multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    input.dataset.tour = "file-input";
    document.body.appendChild(input);
    let settled = false;
    input.addEventListener("change", () => {
      if (settled) return;
      settled = true;
      resolve(multiple ? [...input.files] : input.files[0] || null);
      input.remove();
    });
    // Firefox can fire "cancel" just before "change": wait a moment before giving up.
    input.addEventListener("cancel", () => setTimeout(() => { if (!settled) { settled = true; resolve(null); input.remove(); } }, 600));
    input.click();
  });
}

/** Write bytes to a handle (Chrome/Edge). */
export async function writeHandle(handle, bytes) {
  if (handle.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
    if ((await handle.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("Permission to write the file was refused");
  }
  const w = await handle.createWritable();
  await w.write(bytes);
  await w.close();
}

/** Save As: pick a location (Chrome/Edge) or download. Returns { handle, name } or null if cancelled. */
export async function saveAs(bytes, name, downloadFn) {
  if (canWriteFiles()) {
    try {
      const handle = await showSaveFilePicker({ suggestedName: name, types: PICKER_TYPES });
      await writeHandle(handle, bytes);
      return { handle, name: handle.name, method: "file" };
    } catch (e) {
      if (e.name === "AbortError") return null;
      console.warn("showSaveFilePicker failed, downloading instead", e);
    }
  }
  downloadFn(bytes, name);
  return { handle: null, name, method: "download" };
}
