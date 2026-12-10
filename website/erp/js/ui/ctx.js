/* Shared UI state: the open company, the route, per-view state and
 * the hooks views use to navigate and refresh. */
export const ctx = {
  S: null,              // Store of the open company
  SQL: null,            // sql.js module
  fileName: null,       // name of the project file on disk
  fileHandle: null,     // File System Access handle (Chrome / Edge)
  dirty: false,         // changes not yet saved to the project file
  route: { path: "/", parts: [], query: {} },
  view: {},             // per-view UI state (tabs, filters…)
  doc: null,            // { type, id } of the document on screen (Behind the scenes)
  panels: { behind: false, lab: false },
  lab: null,            // the lab open in the lab panel
  go: (hash) => { location.hash = hash; },
  refresh: () => {},
  openCompany: null,    // (store, { name, handle }) → void
  closeCompany: null,
};
/** Per-view state with a default. */
export function vs(key, init) {
  if (!(key in ctx.view)) ctx.view[key] = typeof init === "function" ? init() : init;
  return ctx.view[key];
}
export function setVs(key, value) { ctx.view[key] = value; ctx.refresh(); }
