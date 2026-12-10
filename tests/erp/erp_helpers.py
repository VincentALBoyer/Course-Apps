"""Helpers shared by the EduERP end-to-end tests (and the instructor build
script): drive the app like a student, read the database from Python and
verify an .eduerp file independently of the app."""
import hashlib
import json
import sqlite3
from pathlib import Path

# Chromium has the File System Access API (save in place). Tests replace the
# native pickers by in-memory fakes so "Save" can be checked without a dialog.
FAKE_FS = """
(() => {
  if (typeof window.showSaveFilePicker !== 'function') return;
  window.__saved = [];
  const handle = (name) => ({
    name, kind: 'file',
    queryPermission: async () => 'granted', requestPermission: async () => 'granted',
    createWritable: async () => { const parts = []; return {
      write: async (b) => parts.push(b instanceof Uint8Array ? b : new Uint8Array(b)),
      close: async () => { const n = parts.reduce((s, p) => s + p.length, 0); const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } window.__saved.push({ name, bytes: Array.from(all) }); },
    }; },
  });
  window.showSaveFilePicker = async (opts) => handle(opts && opts.suggestedName || 'company.eduerp');
  // Opening goes through a classic <input type=file> in the tests (same as Safari/Firefox).
  delete window.showOpenFilePicker;
})();
"""


def boot(page, base, *, lang="en", demo=False):
    """Open the app (fresh profile) and wait until it is ready."""
    page.add_init_script(f"try {{ localStorage.setItem('erp-lang', '{lang}'); }} catch (e) {{}}")
    page.add_init_script(FAKE_FS)
    page.goto(base + "website/erp/" + ("?demo=1#/" if demo else "#/"))
    page.wait_for_function("window.__erp && window.__erp.ctx && window.__erp.ctx.SQL")
    return page


def js(page, expr, arg=None):
    """Evaluate `expr` with S (the open company's store), D (domain) in scope."""
    return page.evaluate("([expr, arg]) => { const { ctx, D } = window.__erp; const S = ctx.S; return (new Function('S', 'D', 'ctx', 'arg', 'return (' + expr + ')'))(S, D, ctx, arg); }", [expr, arg])


def sql(page, query, params=None):
    return page.evaluate("([q, p]) => window.__erp.ctx.S.all(q, p || [])", [query, params or []])


def val(page, query, params=None):
    return page.evaluate("([q, p]) => window.__erp.ctx.S.val(q, p || [])", [query, params or []])


def go(page, hash_):
    page.evaluate(f"location.hash = {json.dumps(hash_)}")
    page.wait_for_function("h => location.hash === h && document.querySelector('#main') && !document.querySelector('#main .boot')", arg=hash_)
    page.wait_for_timeout(150)


def click(page, tour, **kw):
    page.click(f"[data-tour='{tour}']", **kw)
    page.wait_for_timeout(120)


def modal_button(page, text):
    page.click(f".modal .modal-foot button:has-text('{text}')")
    page.wait_for_timeout(150)


def create_company(page, student_id, *, name="", industry="furniture", level=0):
    page.fill("#w-sid", student_id)
    if name:
        page.fill("#w-sname", name)
    page.select_option("#w-industry", industry)
    page.select_option("#w-start", str(level))
    click(page, "w-create")
    page.wait_for_function("() => window.__erp.ctx.S")


def download(page, action, dest_dir):
    """Run `action` (a callable that triggers a download) and save the file."""
    with page.expect_download() as d:
        action()
    path = Path(dest_dir) / d.value.suggested_filename
    d.value.save_as(path)
    return path


def save_project(page, dest_dir):
    """Press 💾 Save. Chromium: the fake picker captures the bytes; Safari/Firefox: a download."""
    has_fs = page.evaluate("typeof window.showSaveFilePicker === 'function'")
    if has_fs:
        n = page.evaluate("window.__saved.length")
        click(page, "btn-save")
        page.wait_for_function("n => window.__saved.length > n", arg=n)
        saved = page.evaluate("window.__saved[window.__saved.length - 1]")
        path = Path(dest_dir) / saved["name"]
        path.write_bytes(bytes(saved["bytes"]))
        return path, "file"
    return download(page, lambda: click(page, "btn-save"), dest_dir), "download"


# ── independent checks on an .eduerp file (Python's sqlite3) ─────────────
def event_hash(row, prev):
    parts = [prev or "", row["ts_virtual"], row["command"], row["doc_type"] or "",
             "" if row["doc_id"] is None else str(row["doc_id"]), row["doc_number"] or "", row["message"], row["payload_json"] or ""]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def verify_file(path):
    """Open the file with Python's sqlite3: integrity, foreign keys, hash chain. Returns a summary dict."""
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
        fk = con.execute("PRAGMA foreign_key_check").fetchall()
        prev, broken, n = None, None, 0
        for r in con.execute("SELECT * FROM event_log ORDER BY id"):
            n += 1
            if (r["prev_hash"] or None) != (prev or None) or event_hash(r, r["prev_hash"]) != r["hash"]:
                broken = r["id"]
                break
            prev = r["hash"]
        settings = {r["key"]: r["value"] for r in con.execute("SELECT key, value FROM settings")}
        counts = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in
                  ["partner", "product", "opportunity", "sale_order", "purchase_order", "picking", "invoice", "payment", "event_log", "doc_link"]}
        return {"integrity": integrity, "fk_violations": len(fk), "chain_ok": broken is None, "chain_broken_at": broken, "events": n, "settings": settings, "counts": counts}
    finally:
        con.close()


# ── student flows (used by the tests and the instructor build script) ────
def import_workbook(page, path, fix=None):
    """Upload a workbook on the Import page and import every sheet in order.
    `fix(sheet, results_text)` may change mappings/policies before Import.
    Returns the list of sheets imported."""
    go(page, "#/import")
    page.set_input_files("[data-tour='import-file']", str(path))
    page.wait_for_function("n => document.querySelector('[data-tour=\"import-sheets\"]') && document.querySelector('#main').innerText.includes(n)", arg=Path(path).name)
    seen = []
    for _ in range(10):
        sheet = page.inner_text(".sheet-tabs .chip.active").replace("✓", "").strip()
        if sheet in seen:
            break
        seen.append(sheet)
        click(page, "import-test")
        text = page.inner_text("[data-tour='import-results']")
        if fix:
            fix(sheet, text)
            text = page.inner_text("[data-tour='import-results']")
        assert text.strip().startswith("✓"), f"{sheet}: {text[:400]}"  # "Everything seems valid" / "Todo parece válido"
        click(page, "import-run")
        page.wait_for_timeout(200)
    return seen


def setup_fixers(page):
    """What a student does with the planted problems of each workbook, in the import screen."""
    def crm(sheet, text):
        if sheet == "Customers":
            assert ("is mapped from 2 columns" in text and "not a valid email" in text) or ("está mapeado desde 2 columnas" in text and "no es un correo electrónico válido" in text), text
            page.select_option("[data-tour='map-company']", "")
            click(page, "import-test")
            page.select_option("[data-tour='policy-email']", "empty")
            page.wait_for_timeout(150)
        if sheet == "Opportunities":
            assert "Proposal" in text, text  # the unknown stage
            page.select_option("[data-tour='policy-stage_id']", "empty")
            page.wait_for_timeout(150)

    def srm(sheet, text):
        if sheet == "VendorPrices":
            assert "No matching record found" in text or "No se encontró ningún registro" in text, text
            page.select_option("[data-tour='policy-product_id']", "skip")
            page.wait_for_timeout(150)

    def erp(sheet, text):
        if sheet == "Stock":
            assert '"Stock"' in text, text
            page.select_option("[data-tour='policy-location_id']", "empty")
            page.wait_for_timeout(150)
    return {"crm": crm, "srm": srm, "erp": erp}


def fix_reorder_rules(src, dst):
    """min > max cannot be imported: fix it in the file (as in Excel), save a copy."""
    import openpyxl
    wb = openpyxl.load_workbook(src)
    for row in wb["ReorderRules"].iter_rows(min_row=2):
        if row[1].value > row[2].value:
            row[1].value, row[2].value = row[2].value, row[1].value
    wb.save(dst)
    return dst


def download_workbooks(page, dest_dir):
    go(page, "#/import/workbooks")
    return {part: download(page, lambda p=part: click(page, f"btn-wb-{p}"), dest_dir) for part in ["crm", "srm", "erp"]}


def apply_physical_inventory(page):
    go(page, "#/inventory/count")
    click(page, "btn-apply-inventory")
    if page.query_selector(".modal .modal-foot"):
        page.click(".modal .modal-foot .btn.primary")
    page.wait_for_function("() => window.__erp.ctx.S.val(\"SELECT COUNT(*) FROM event_log WHERE command = 'applyInventory'\") > 0")


CLEAN_DATA = """(() => {
  const dup = S.get("SELECT p2.id FROM partner p1 JOIN partner p2 ON p2.name = p1.name AND p2.id > p1.id WHERE p1.is_customer = 1");
  if (dup) D.savePartner(S, { active: 0 }, dup.id);
  for (const p of S.all("SELECT id, code FROM partner WHERE is_customer = 1 AND (email IS NULL OR email = '')")) D.savePartner(S, { email: 'compras@' + p.code.toLowerCase() + '.example.com' }, p.id);
  for (const p of S.all("SELECT id, sale_price FROM product WHERE cost >= sale_price")) D.saveProduct(S, { cost: Math.round(p.sale_price * 0.7) }, p.id, 'purchase');
  for (const p of S.all("SELECT p.id FROM product p WHERE NOT EXISTS (SELECT 1 FROM vendor_price v WHERE v.product_id = p.id)")) {
    const v = S.get("SELECT id FROM partner WHERE is_vendor = 1 AND active = 1 ORDER BY id LIMIT 1");
    D.saveVendorPrice(S, { vendor_id: v.id, product_id: p.id, price: S.val('SELECT cost FROM product WHERE id = ?', [p.id]), min_qty: 1, lead_time_days: 6 });
  }
  for (const o of S.all("SELECT id FROM opportunity WHERE stage_id IS NULL")) D.moveStage(S, o.id, S.val("SELECT id FROM crm_stage WHERE name = 'Proposition'"));
  ctx.refresh();
})()"""


def wait_sql(page, query, expected):
    page.wait_for_function("([q, e]) => window.__erp.ctx.S.val(q) === e", arg=[query, expected])


def pipeline_by_hand(page):
    """Session 4: opportunity → quotation → order with a shortage → replenishment →
    PO → receipt → delivery → invoice → payment, and the vendor bill → payment.
    Everything through the screens. Returns the ids of the documents."""
    prod = sql(page, "SELECT p.id, p.code, q.on_hand FROM product p JOIN stock_quant q ON q.product_id = p.id JOIN reorder_rule r ON r.product_id = p.id "
                     "WHERE p.track_inventory = 1 AND p.active = 1 ORDER BY q.on_hand, p.id LIMIT 1")[0]
    opp = val(page, "SELECT id FROM opportunity WHERE status = 'open' ORDER BY id LIMIT 1")
    go(page, f"#/crm/opportunity/{opp}")
    click(page, "btn-new-quotation")
    page.wait_for_function("location.hash.startsWith('#/sales/order/')")
    so = int(page.evaluate("location.hash.split('/').pop()"))
    page.select_option("[data-tour='line-product']", str(prod["id"]))
    page.fill("[data-tour='line-qty']", str(int(prod["on_hand"]) + 6))
    click(page, "btn-add-line")
    click(page, "btn-confirm")
    modal_button(page, "Yes, mark it won")
    wait_sql(page, f"SELECT state FROM sale_order WHERE id = {so}", "sale")
    out = val(page, "SELECT id FROM picking WHERE origin_type = 'sale_order' AND origin_id = ? AND type = 'out'", [so])

    go(page, "#/inventory/replenishment")
    click(page, f"btn-order-once-{prod['code']}")
    po = val(page, "SELECT o.id FROM purchase_order o JOIN purchase_line l ON l.order_id = o.id WHERE l.product_id = ? AND o.state = 'rfq' ORDER BY o.id DESC LIMIT 1", [prod["id"]])
    go(page, f"#/purchase/order/{po}")
    click(page, "btn-confirm-po")
    wait_sql(page, f"SELECT state FROM purchase_order WHERE id = {po}", "purchase")
    rec = val(page, "SELECT id FROM picking WHERE origin_type = 'purchase_order' AND origin_id = ? AND type = 'in'", [po])
    for _ in range(4):
        if val(page, "SELECT arrival_date <= (SELECT value FROM settings WHERE key = 'virtual_date') FROM picking WHERE id = ?", [rec]):
            break
        click(page, "btn-advance-week")
        page.wait_for_timeout(250)
    go(page, f"#/inventory/picking/{rec}")
    click(page, "btn-validate")
    wait_sql(page, f"SELECT state FROM picking WHERE id = {rec}", "done")

    go(page, f"#/inventory/picking/{out}")
    click(page, "btn-validate")
    if page.query_selector("[data-tour='backorder-dialog']"):
        click(page, "btn-create-backorder")
    wait_sql(page, f"SELECT state FROM picking WHERE id = {out}", "done")

    go(page, f"#/sales/order/{so}")
    click(page, "btn-create-invoice")
    page.wait_for_function("location.hash.startsWith('#/invoicing/invoice/')")
    inv = int(page.evaluate("location.hash.split('/').pop()"))
    click(page, "btn-post")
    click(page, "btn-register-payment")
    click(page, "dialog-ok")
    wait_sql(page, f"SELECT payment_state FROM invoice WHERE id = {inv}", "paid")

    go(page, f"#/purchase/order/{po}")
    click(page, "btn-create-bill")
    page.wait_for_function("location.hash.startsWith('#/invoicing/invoice/')")
    bill = int(page.evaluate("location.hash.split('/').pop()"))
    click(page, "btn-post")
    click(page, "btn-register-payment")
    click(page, "dialog-ok")
    wait_sql(page, f"SELECT payment_state FROM invoice WHERE id = {bill}", "paid")
    return {"opp": opp, "so": so, "out": out, "po": po, "rec": rec, "inv": inv, "bill": bill, "product": prod}
