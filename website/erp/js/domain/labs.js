/* Guided-lab engine (no DOM): steps come from data files (labs/*.json);
 * each step has a check evaluated on the database and/or the current
 * screen. Progress is stored in the project file. */

/** Evaluate a step check. ui = { route }. */
export function checkStep(S, step, ui = {}) {
  const c = step.check;
  if (!c) return false;
  const tests = [];
  if (c.sql) {
    let v = null;
    try { v = S.val(c.sql); } catch (e) { console.warn("lab check failed", step.id, e); return false; }
    tests.push(Number(v || 0) >= (c.min ?? 1));
  }
  if (c.route) tests.push(new RegExp(c.route).test(ui.route || ""));
  if (c.setting) tests.push(String(S.setting(c.setting.key, "")) === String(c.setting.equals));
  return tests.length > 0 && tests.every(Boolean);
}

/** Values for {{name}} placeholders in lab text (e.g. a product of this company). */
export function labVars(S, lab) {
  const out = {};
  for (const [k, sql] of Object.entries(lab.vars || {})) {
    try { out[k] = S.val(sql) ?? "—"; } catch (e) { out[k] = "—"; }
  }
  return out;
}
export const fillVars = (text, vars) => String(text || "").replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));

export function labProgress(S, labId) {
  return new Set(S.all("SELECT step_id FROM lab_progress WHERE lab_id = ?", [labId]).map((r) => r.step_id));
}

/** Tick every step whose check passes (steps are completed in order). Returns newly done ids. */
export function updateLab(S, lab, ui) {
  const done = labProgress(S, lab.id);
  const newly = [];
  for (const step of lab.steps) {
    if (done.has(step.id)) continue;
    if (step.check?.manual) break;
    if (checkStep(S, step, ui)) newly.push(step.id);
    else break;
  }
  if (newly.length) {
    S.tx(() => { for (const id of newly) S.run("INSERT OR IGNORE INTO lab_progress(lab_id, step_id, done_at) VALUES (?,?,?)", [lab.id, id, S.today()]); });
  }
  return newly;
}
export function markStep(S, labId, stepId) {
  S.tx(() => S.run("INSERT OR IGNORE INTO lab_progress(lab_id, step_id, done_at) VALUES (?,?,?)", [labId, stepId, S.today()]));
}
export function resetLab(S, labId) {
  S.tx(() => S.run("DELETE FROM lab_progress WHERE lab_id = ?", [labId]));
}
