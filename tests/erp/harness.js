/* Tiny test runner for the EduERP domain layer, run in a real browser
 * (Chromium, WebKit, Firefox) by tests/erp/test_erp.py. */
const tests = [];
export function test(name, fn) { tests.push({ name, fn }); }

export class AssertionError extends Error {}
export function assert(cond, msg = "assertion failed") { if (!cond) throw new AssertionError(msg); }
export function eq(actual, expected, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${msg ? msg + ": " : ""}expected ${e}, got ${a}`);
}
export function near(actual, expected, tol = 1e-6, msg = "") {
  if (!(Math.abs(actual - expected) <= tol)) throw new AssertionError(`${msg ? msg + ": " : ""}expected ≈${expected}, got ${actual}`);
}
export function throws(fn, pattern, msg = "") {
  try { fn(); } catch (e) {
    if (pattern && !new RegExp(pattern, "i").test(e.message)) throw new AssertionError(`${msg ? msg + ": " : ""}error "${e.message}" does not match /${pattern}/`);
    return e;
  }
  throw new AssertionError(`${msg ? msg + ": " : ""}expected an error${pattern ? ` matching /${pattern}/` : ""}`);
}

export async function run() {
  const results = [];
  for (const tc of tests) {
    const t0 = performance.now();
    try {
      await tc.fn();
      results.push({ name: tc.name, ok: true, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      results.push({ name: tc.name, ok: false, error: `${e.message}\n${e.stack || ""}`, ms: Math.round(performance.now() - t0) });
    }
  }
  return results;
}
