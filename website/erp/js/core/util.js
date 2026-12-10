/* Small pure helpers shared by the domain layer and the UI: money in
 * integer cents, ISO dates, a seeded random generator, SHA-256, CSV.
 * No DOM access here, so the domain can be tested anywhere. */

/** A business-rule violation the student should see (not a bug). */
export class UserError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "UserError";
    this.details = details;
  }
}

// ── money (integer cents) ────────────────────────────────────────────────
export const toCents = (x) => {
  if (x === null || x === undefined || x === "") return 0;
  const n = typeof x === "number" ? x : Number(String(x).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
};
export const fromCents = (c) => (c || 0) / 100;
export function fmtMoney(cents, { sign = false, decimals = 2 } = {}) {
  const v = (cents || 0) / 100;
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const neg = v < 0 ? "−" : sign && v > 0 ? "+" : "";
  return `${neg}$${s}`;
}
export const fmtNum = (x, d = 0) =>
  x === null || x === undefined || Number.isNaN(x) ? "—" : Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const fmtPct = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
export const round2 = (x) => Math.round(x * 100) / 100;

// ── dates (ISO yyyy-mm-dd, timezone free) ─────────────────────────────────
const MS_DAY = 86400000;
const toUTC = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromUTC(toUTC(iso) + Math.round(n) * MS_DAY);
export const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / MS_DAY); // b − a
export const weekday = (iso) => new Date(toUTC(iso)).getUTCDay(); // 0 = Sunday
export const isISODate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(toUTC(s)) && fromUTC(toUTC(s)) === s;
let DATE_LOCALE = "en-GB";
/** Called by i18n.setLang: "es" shows "12 ene 2027", "en" shows "12 Jan 2027". */
export function setDateLocale(lang) { DATE_LOCALE = lang === "es" ? "es-MX" : "en-GB"; }
export function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(toUTC(iso));
  return d.toLocaleDateString(DATE_LOCALE, { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}
/** Excel serial date or Date or string → ISO, or null. */
export function toISODate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return fromUTC(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
  }
  if (typeof v === "number" && v > 20000 && v < 80000) return fromUTC(Date.UTC(1899, 11, 30) + Math.round(v) * MS_DAY);
  const s = String(v).trim();
  if (isISODate(s)) return s;
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); // dd/mm/yyyy
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return isISODate(iso) ? iso : null;
  }
  return null;
}

// ── seeded random numbers (deterministic per company) ────────────────────
/** cyrb128 string hash → four 32-bit seeds. */
function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}
/** sfc32 generator seeded from any string: same string → same sequence. */
export function rngFrom(seed) {
  let [a, b, c, d] = cyrb128(String(seed));
  const next = () => {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  const r = {
    random: next,
    uniform: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    normal(mu = 0, sd = 1) {
      let u = 0;
      while (u === 0) u = next();
      return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
    },
    shuffle(arr) {
      const a2 = arr.slice();
      for (let i = a2.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a2[i], a2[j]] = [a2[j], a2[i]];
      }
      return a2;
    },
    sample(arr, k) { return r.shuffle(arr).slice(0, k); },
    /** Round to a "nice" price step. */
    nice(x, step) { return Math.max(step, Math.round(x / step) * step); },
  };
  return r;
}

// ── SHA-256 (synchronous, UTF-8) for the hash-chained event log ─────────
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
export function sha256Hex(text) {
  const msg = new TextEncoder().encode(text);
  const bitLen = msg.length * 8;
  const padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

// ── CSV ──────────────────────────────────────────────────────────────────
/** rows: array of objects; cols: array of keys (default: keys of first row).
 *  Excel on Windows and macOS reads UTF-8 correctly only with a BOM. */
export function toCSV(rows, cols, { bom = true } = {}) {
  cols = cols || (rows.length ? Object.keys(rows[0]) : []);
  const q = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(","), ...rows.map((r) => cols.map((c) => q(r[c])).join(","))];
  return (bom ? "﻿" : "") + lines.join("\r\n") + "\r\n";
}
/** Minimal RFC-4180 CSV parser → array of arrays (handles quotes, CRLF, BOM, ; or , separators). */
export function parseCSV(text) {
  text = String(text).replace(/^﻿/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

// ── misc ─────────────────────────────────────────────────────────────────
export const norm = (s) =>
  String(s ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
export const mean = (arr) => (arr.length ? sum(arr) / arr.length : null);
export function stdev(arr) {
  if (arr.length < 2) return arr.length ? 0 : null;
  const m = mean(arr);
  return Math.sqrt(sum(arr, (x) => (x - m) ** 2) / (arr.length - 1));
}
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ""));
/** Mexican RFC: 3–4 letters, 6 digits (date), 3 alphanumerics. */
export const isRFC = (s) => /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/i.test(String(s || ""));
export const isPhone = (s) => String(s || "").replace(/\D/g, "").length >= 8;
export const pad = (n, w = 5) => String(n).padStart(w, "0");
