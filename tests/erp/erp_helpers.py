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


def create_company(page, student_id, *, name="", industry="furniture", company="Mi Empresa SA de CV"):
    """The welcome form: the student types the company name, picks an industry
    and enters their ID. The company starts empty (the workbooks come next)."""
    page.fill("#w-company", company)
    page.fill("#w-sid", student_id)
    if name:
        page.fill("#w-sname", name)
    page.select_option("#w-industry", industry)
    click(page, "w-create")
    page.wait_for_function("() => window.__erp.ctx.S")


def open_company_at_stage(page, student_id, *, name="", industry="furniture", company="", stage=3):
    """What the instructor's catch-up file gives (checker → Rebuild): a company
    at a later set-up stage (1 CRM, 2 CRM + SRM, 3 set-up complete)."""
    page.evaluate("""([sid, name, industry, company, stage]) => {
      const { ctx, D, Store } = window.__erp;
      ctx.openCompany(D.companyAtStage(new Store(ctx.SQL), { industry, studentId: sid, studentName: name, companyName: company, stage }), { dirty: true });
      location.hash = '#/';
    }""", [student_id, name, industry, company, stage])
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
# Where each import is started from: (section route, tour id of the ⬆ Import menu item or None).
IMPORT_FROM = {
    "customers": ("#/crm/customers", None), "products_sales": ("#/products", "import-products_sales"),
    "opportunities": ("#/crm", None), "suppliers": ("#/purchase/vendors", None),
    "products_purchase": ("#/products", "import-products_purchase"), "vendor_prices": ("#/purchase/prices", None),
    "products_inventory": ("#/products", "import-products_inventory"), "stock": ("#/inventory/count", None),
    "reorder_rules": ("#/inventory/rules", None), "payment_terms": ("#/import", "goto-import-payment_terms"),
}
IMPORT_ORDER = list(IMPORT_FROM)


def open_import(page, entity):
    """Open the import screen of `entity` from its section, like a student (⬆ Import)."""
    route, item = IMPORT_FROM[entity]
    go(page, route)
    if entity == "payment_terms":
        click(page, item)
    else:
        click(page, "btn-import")
        if item:
            click(page, item)
    page.wait_for_function("h => location.hash === h", arg=f"#/import/{entity}")


def download_raw_data(page, dest_dir):
    go(page, "#/import")
    return download(page, lambda: click(page, "btn-raw-data"), dest_dir)


def download_template(page, entity, dest_dir, kind="xlsx"):
    open_import(page, entity)
    return download(page, lambda: click(page, "btn-template" if kind == "xlsx" else "btn-template-csv"), dest_dir)


def import_file(page, entity, path, fix=None, *, sheet=None):
    """Upload a file on the import screen of `entity`, Test, let `fix(results_text)`
    change mappings/policies, check the test is green, Import. Returns the results text."""
    open_import(page, entity)
    page.set_input_files("[data-tour='import-file']", str(path))
    page.wait_for_selector("[data-tour='import-mapping']")
    if sheet:
        click(page, f"sheet-{sheet}")
    click(page, "import-test")
    text = page.inner_text("[data-tour='import-results']")
    if fix:
        fix(text)
        text = page.inner_text("[data-tour='import-results']")
    assert text.strip().startswith("✓"), f"{entity}: {text[:500]}"  # "Everything seems valid" / "Todo parece válido"
    click(page, "import-run")
    page.wait_for_selector("[data-tour='import-done']")
    return text


# ── the student's Excel work: raw data → the import templates ────────────
LIFE = {"Prospecto": "prospect", "Activo": "active", "En riesgo": "at_risk", "Perdido": "lost"}
STAGE = {"Nuevo": "New", "Calificado": "Qualified", "Propuesta": "Proposition", "Ganado": "Won"}
YES = {"Sí": 1, "Si": 1, "No": 0}


def _rows(wb, sheet):
    values = list(wb[sheet].values)
    head = [str(h).strip() for h in values[0]]
    return [dict(zip(head, r)) for r in values[1:] if any(v not in (None, "") for v in r)]


def raw_to_template_rows(raw_path, *, fix_errors=False):
    """What a student does in Excel: copy each raw sheet into the template's
    columns and convert the values (statuses and stages to the ERP's values,
    "30 días" → the term code, "7 días" → 7…). With fix_errors, the planted
    data errors are also corrected in the file; without, they are left for
    the import Test to find. Returns {entity: [template row dicts]}."""
    import openpyxl
    wb = openpyxl.load_workbook(raw_path, data_only=True)
    terms = _rows(wb, "Condiciones de pago")
    term_by_name = {t["Descripción"]: t["Código"] for t in terms}
    term_by_days = {t["Días"]: t["Código"] for t in terms}
    clientes = _rows(wb, "Clientes")
    if fix_errors:
        seen, keep = set(), []
        for c in clientes:  # the duplicate customer (same name, new number) is dropped
            if c["Razón social"] in seen:
                continue
            seen.add(c["Razón social"])
            keep.append(c)
        clientes = keep
    out = {}
    out["customers"] = [{
        "code": c["No. cliente"], "name": c["Razón social"],
        "email": c["Correo electrónico"].replace("@@", "@") if fix_errors else c["Correo electrónico"],
        "phone": c["Teléfono"], "city": c["Ciudad"], "rfc": c["RFC"], "segment": c["Segmento"], "lifecycle_stage": LIFE[c["Estatus"]],
        "avg_qty_week": c["Piezas por semana (prom.)"], "variability_cv": c["Variabilidad (CV)"], "payment_delay_days": c["Días promedio de pago"],
        "payment_term": term_by_name[c["Condición de pago"]]} for c in clientes]
    cat = _rows(wb, "Catálogo")
    out["products_sales"] = [{"code": p["Clave"], "name": p["Descripción"], "category": p["Línea"], "uom": p["Unidad"], "sale_price": p["Precio de lista"],
                              "can_sell": YES[p["Se vende"]], "demand_weight": p["Popularidad"]} for p in cat]
    out["opportunities"] = [{"name": o["Oportunidad"], "customer": o["Cliente"], "expected_revenue": o["Monto estimado"], "stage": STAGE[o["Etapa"]],
                             "expected_close": o["Cierre estimado"]} for o in _rows(wb, "Oportunidades")]
    out["suppliers"] = [{"code": v["Clave"], "name": v["Proveedor"], "email": v["Correo"], "phone": v["Teléfono"], "city": v["Ciudad"], "rfc": v["RFC"],
                         "kraljic_impact": v["Impacto en utilidad (1-5)"], "kraljic_risk": v["Riesgo de suministro (1-5)"], "payment_term": term_by_days[v["Crédito (días)"]],
                         "reliability_pct": v["% entregas a tiempo"], "defect_pct": v["% piezas rechazadas"]} for v in _rows(wb, "Proveedores")]
    out["products_purchase"] = [{"product": p["Clave"], "cost": round(p["Precio de lista"] * 0.7) if fix_errors and p["Costo estándar"] >= p["Precio de lista"] else p["Costo estándar"],
                                 "can_purchase": YES[p["Se compra"]]} for p in cat]
    codes = {p["Clave"] for p in cat}
    precios = _rows(wb, "Lista de precios")
    if fix_errors:
        precios = [x for x in precios if x["Clave producto"] in codes]
    out["vendor_prices"] = [{"supplier": x["Proveedor"], "product": x["Clave producto"], "price": x["Precio unitario"], "min_qty": x["Pedido mínimo"],
                             "lead_time_days": int(str(x["Tiempo de entrega"]).split()[0])} for x in precios]
    out["products_inventory"] = [{"product": p["Clave"], "track_inventory": YES[p["Inventariable"]], "cost_method": "standard"} for p in cat]
    out["stock"] = [{"product": x["Clave"], "location": "WH/Stock" if fix_errors else x["Ubicación"], "counted_qty": x["Cantidad contada"]} for x in _rows(wb, "Conteo físico")]
    out["reorder_rules"] = [{"product": x["Clave"], "min_qty": min(x["Mínimo"], x["Máximo"]) if fix_errors else x["Mínimo"],
                             "max_qty": max(x["Mínimo"], x["Máximo"]) if fix_errors else x["Máximo"], "auto": 0} for x in _rows(wb, "Mín y máx")]
    out["payment_terms"] = [{"code": x["Código"], "name": x["Descripción"], "days": x["Días"]} for x in terms]
    return out


def fill_template(template_path, rows, dest):
    """Write the rows under the template's header row (first sheet), keep the Guideline sheet, save as dest (.xlsx or .csv)."""
    import openpyxl
    wb = openpyxl.load_workbook(template_path)
    ws = wb.worksheets[0]
    head = [c.value for c in ws[1]]
    unknown = set(rows[0]) - set(head) if rows else set()
    assert not unknown, f"columns not in the template {template_path.name}: {unknown}"
    for r in rows:
        ws.append([r.get(h) for h in head])
    dest = Path(dest)
    if dest.suffix == ".csv":
        import csv
        with open(dest, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(head)
            for r in rows:
                w.writerow(["" if r.get(h) is None else r.get(h) for h in head])
    else:
        wb.save(dest)
    return dest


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
    """Operations: opportunity → quotation → order with a shortage → replenishment →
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
