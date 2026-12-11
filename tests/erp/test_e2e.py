"""End-to-end tests of EduERP, driven like a student would, in Chromium,
WebKit (Safari's engine) and Firefox:

1. Set-up (CRM, SRM, ERP): create a company, download the raw data (the
   company's old spreadsheets), map a raw sheet by hand, then fill each
   section's template from it (as a student does in Excel) and import it
   from the section's ⬆ Import button (planted errors: bad email, unknown
   product/location, min > max fixed in the file), clean the data, save, and
   verify the saved file with Python's sqlite3.
2. Operations by hand: opportunity → quotation → order (shortage) →
   replenishment → PO → receipt → delivery → invoice → payment, and the
   vendor bill → payment (three-way match); save, reopen, check.
3. Exports (star schema xlsx, CSV zip, event log) and the instructor checker.
"""
import json
import sqlite3
import zipfile

import openpyxl
import pytest

from erp_helpers import (CLEAN_DATA, IMPORT_ORDER, apply_physical_inventory, boot, click, create_company, download, download_raw_data, download_template, fill_template, go,
                         import_file, js, open_company_at_stage, open_import, pipeline_by_hand, raw_to_template_rows, save_project, sql, val, verify_file)


def test_setup_by_import(page, server, tmp_path):
    boot(page, server + "/")
    create_company(page, "A01234567", name="Ana López", industry="furniture", company="Muebles Ana SA de CV")
    page.wait_for_function("location.hash === '#/import'")
    raw = download_raw_data(page, tmp_path)
    assert raw.name == "A01234567_raw_data.xlsx"

    # The raw data: the company's old spreadsheets, in other formats, with planted errors.
    wb = openpyxl.load_workbook(raw)
    assert wb.sheetnames == ["Léeme", "Clientes", "Catálogo", "Oportunidades", "Proveedores", "Lista de precios", "Conteo físico", "Mín y máx", "Condiciones de pago"]
    clientes = list(wb["Clientes"].values)
    assert clientes[0][:2] == ("No. cliente", "Razón social") and any("@@" in str(r[2]) for r in clientes[1:])
    assert {r[4] for r in list(wb["Oportunidades"].values)[1:]} <= {"Nuevo", "Calificado", "Propuesta", "Ganado"}
    assert all(str(r[5]).endswith("días") for r in list(wb["Lista de precios"].values)[1:])
    assert any(r[2] > r[3] for r in list(wb["Mín y máx"].values)[1:]), "planted min > max"

    # As in Odoo, the raw sheet itself can be uploaded and its columns mapped by hand:
    # the ERP then refuses the values in the old formats.
    open_import(page, "customers")
    page.set_input_files("[data-tour='import-file']", str(raw))
    page.wait_for_selector("[data-tour='import-mapping']")
    click(page, "sheet-Clientes")
    assert page.input_value("[data-tour='map-rfc']") == "rfc"  # a name the importer knows
    for col, field in [("no_cliente", "code"), ("razon_social", "name"), ("correo_electronico", "email"), ("estatus", "lifecycle_stage"), ("condicion_de_pago", "customer_term_id")]:
        page.select_option(f"[data-tour='map-{col}']", field)
    click(page, "import-test")
    text = page.inner_text("[data-tour='import-results']")
    assert '"Activo"' in text and '"30 días"' in text and "@@" in text, text[:600]
    click(page, "import-cancel")
    assert val(page, "SELECT COUNT(*) FROM partner") == 0

    # The student's work: one template per section, filled from the raw data.
    rows = raw_to_template_rows(raw)
    filled, templates = {}, {}
    for ent in IMPORT_ORDER:
        kind = "csv" if ent == "suppliers" else "xlsx"  # both formats work
        tpl = templates[ent] = download_template(page, ent, tmp_path, kind="xlsx")
        assert tpl.name == f"template_{ent}.xlsx"
        tw = openpyxl.load_workbook(tpl)
        assert len(tw.sheetnames) == 2 and list(tw.worksheets[0].values)[0][0], tw.sheetnames  # header row + Guideline
        filled[ent] = fill_template(tpl, rows[ent], tmp_path / f"filled_{ent}.{kind}")

    def policy(field, value):
        def fix(text):
            page.select_option(f"[data-tour='policy-{field}']", value)
            page.wait_for_timeout(150)
        return fix

    import_file(page, "customers", filled["customers"], policy("email", "empty"))  # the mistyped email
    import_file(page, "products_sales", filled["products_sales"])
    import_file(page, "opportunities", filled["opportunities"])  # customers by name, stages translated
    import_file(page, "suppliers", filled["suppliers"])  # a CSV
    text = import_file(page, "products_purchase", filled["products_purchase"])
    assert "negative margin" in text or "margen negativo" in text, text[:400]
    import_file(page, "vendor_prices", filled["vendor_prices"], policy("product_id", "skip"))  # unknown product code
    import_file(page, "products_inventory", filled["products_inventory"])
    import_file(page, "stock", filled["stock"], policy("location_id", "empty"))  # "Almacén"
    # min > max: refused (all or nothing) → fixed in the file → imported.
    open_import(page, "reorder_rules")
    page.set_input_files("[data-tour='import-file']", str(filled["reorder_rules"]))
    page.wait_for_selector("[data-tour='import-mapping']")
    click(page, "import-test")
    assert "is smaller than min" in page.inner_text("[data-tour='import-results']")
    for r in rows["reorder_rules"]:
        r["min_qty"], r["max_qty"] = min(r["min_qty"], r["max_qty"]), max(r["min_qty"], r["max_qty"])
    fixed = fill_template(templates["reorder_rules"], rows["reorder_rules"], tmp_path / "filled_reorder_rules_fixed.xlsx")
    import_file(page, "reorder_rules", fixed)
    import_file(page, "payment_terms", filled["payment_terms"])

    counts = sql(page, "SELECT (SELECT COUNT(*) FROM partner WHERE is_customer = 1) c, (SELECT COUNT(*) FROM partner WHERE is_vendor = 1) v, (SELECT COUNT(*) FROM product) p, (SELECT COUNT(*) FROM reorder_rule) r, (SELECT COUNT(*) FROM opportunity) o, (SELECT COUNT(*) FROM payment_term WHERE code = '90D') t")[0]
    assert counts == {"c": 9, "v": 5, "p": 10, "r": 6, "o": 8, "t": 1}
    assert val(page, "SELECT COUNT(*) FROM opportunity WHERE stage_id IS NULL") == 0
    assert val(page, "SELECT value FROM settings WHERE key = 'company_name'") == "Muebles Ana SA de CV"
    go(page, "#/import")
    assert page.inner_text("[data-tour='import-list']").count("✓") == len(IMPORT_ORDER)

    # Physical inventory: Apply all posts the counted stock.
    apply_physical_inventory(page)
    assert val(page, "SELECT SUM(on_hand) FROM stock_quant") > 0

    # Clean the data the way the data-quality page asks (same commands as the forms).
    dq_before = js(page, "D.dataQuality(S).score")
    js(page, CLEAN_DATA)
    dq = js(page, "D.dataQuality(S)")
    assert dq["score"] >= 95 > dq_before, (dq_before, [c for c in dq["checks"] if not c["pass"]])

    path, how = save_project(page, tmp_path)
    assert path.suffix == ".eduerp" and path.name.startswith("A01234567-")
    f = verify_file(path)
    assert f["integrity"] == "ok" and f["fk_violations"] == 0 and f["chain_ok"], f
    assert f["settings"]["student_id"] == "A01234567" and f["settings"]["student_name"] == "Ana López"
    assert f["counts"]["partner"] == 14 and f["counts"]["product"] == 10
    assert not page.errors, page.errors


def test_clean_raw_data_imports_without_errors(page, server, tmp_path):
    """The raw data, once correctly transformed (planted errors fixed too),
    imports with no error at all, in every section, and reaches DQ ≥ 95."""
    boot(page, server + "/", lang="es")
    create_company(page, "A07654321", industry="pharma", company="Farmacia Luis SA")
    raw = download_raw_data(page, tmp_path)
    rows = raw_to_template_rows(raw, fix_errors=True)
    for ent in IMPORT_ORDER:
        tpl = download_template(page, ent, tmp_path)
        import_file(page, ent, fill_template(tpl, rows[ent], tmp_path / f"{ent}.xlsx"))
    apply_physical_inventory(page)
    js(page, CLEAN_DATA)  # only the product left without a supplier remains to fix
    assert js(page, "D.dataQuality(S).score") >= 95
    assert not page.errors, page.errors


def test_full_pipeline_by_hand(page, server, tmp_path):
    boot(page, server + "/")
    open_company_at_stage(page, "B07654321", name="Luis Pérez", industry="furniture", stage=3)  # catch-up file: set-up complete
    page.wait_for_function("location.hash === '#/'")

    ids = pipeline_by_hand(page)
    assert val(page, "SELECT status FROM opportunity WHERE id = ?", [ids["opp"]]) == "won"
    assert val(page, "SELECT COUNT(*) FROM picking WHERE id = ? AND backorder_of IS NULL", [ids["out"]]) == 1

    s4 = {i["label"]: i["ok"] for i in js(page, "D.checkpoints(S).find(c => c.id === 'ops').items")}
    assert s4["A complete order-to-cash chain done by hand (order → delivery → invoice → payment)"]
    assert s4["A complete procure-to-pay chain done by hand (PO → receipt → bill → payment)"]
    assert s4["A three-way match at 100 %"]
    assert s4["A shortage replenished (order created from Replenishment)"]

    # The document flow shows the whole chain, linked.
    go(page, "#/flow")
    links = val(page, "SELECT COUNT(*) FROM doc_link")
    assert links >= 6
    assert page.query_selector(".flow-svg")

    # Simulate 2 weeks, save, reopen from the file, same data.
    js(page, "(D.simulateWeeks(S, 2, {}), ctx.refresh())")
    path, _ = save_project(page, tmp_path)
    f = verify_file(path)
    assert f["integrity"] == "ok" and f["fk_violations"] == 0 and f["chain_ok"], f
    events = f["events"]
    js(page, "(ctx.dirty = false, ctx.closeCompany())")
    page.wait_for_selector("[data-tour='w-open']")
    with page.expect_file_chooser() as fc:
        click(page, "w-open")
    fc.value.set_files(str(path))
    page.wait_for_function("() => window.__erp.ctx.S && window.__erp.ctx.fileName")
    assert val(page, "SELECT COUNT(*) FROM event_log") == events
    assert js(page, "D.verifyChain(S).ok")
    assert not page.errors, page.errors


def test_exports_and_checker(page, server, tmp_path):
    boot(page, server + "/", demo=True)
    js(page, "(D.simulateWeeks(S, 3, {}), ctx.refresh())")
    go(page, "#/reports/export")
    xlsx = download(page, lambda: click(page, "btn-export-star"), tmp_path)
    wb = openpyxl.load_workbook(xlsx, read_only=True)
    assert {"dim_customer", "dim_product", "dim_date", "fact_sales_line", "fact_invoice", "fact_stock_daily"} <= set(wb.sheetnames), wb.sheetnames
    assert wb["fact_sales_line"].max_row > 1
    zpath = download(page, lambda: click(page, "btn-export-star-zip"), tmp_path)
    with zipfile.ZipFile(zpath) as z:
        assert z.testzip() is None
        names = z.namelist()
        assert "README.txt" in names and "fact_sales_line.csv" in names
        assert z.read("fact_sales_line.csv")[:3] == b"\xef\xbb\xbf"  # BOM: Excel on Windows/Mac reads UTF-8
    ev = download(page, lambda: click(page, "btn-export-eventlog"), tmp_path)
    head = ev.read_bytes().decode("utf-8-sig").splitlines()[0]
    assert head.startswith("case_id,activity,timestamp,resource"), head
    click(page, "btn-file")
    db = download(page, lambda: click(page, "file-download"), tmp_path)
    assert db.suffix == ".eduerp" and verify_file(db)["chain_ok"]

    # Instructor checker: grades the file; flags a copied file.
    cp = tmp_path / "copy.eduerp"
    cp.write_bytes(db.read_bytes())
    page.goto(server + "/website/erp/checker.html")
    page.wait_for_function("window.__checker")
    page.set_input_files("input[type=file][accept*='eduerp']", [str(db), str(cp)])
    page.wait_for_selector("[data-testid='checker-table'] tbody tr")
    rows = page.query_selector_all("[data-testid='checker-table'] tbody tr")
    assert len(rows) == 2
    assert "appears in 2 files" in rows[0].inner_text()
    rows[0].click()
    page.wait_for_selector("[data-testid='checker-detail']")
    csv = download(page, lambda: page.click("button:has-text('Export CSV')"), tmp_path)
    text = csv.read_bytes().decode("utf-8-sig")
    header = text.splitlines()[0]
    assert header.startswith("file,student_id") and len(text.splitlines()) == 3
    assert "crm_done" in header and "ops_complete" in header and "sql" not in header.lower(), header

    # Rebuild a student's company at a set-up stage (the catch-up file).
    page.click("summary:has-text('Class raw data')")
    page.fill("input[aria-label='Student ID']", "C01112223")
    page.fill("input[aria-label='Company name']", "Catch Up SA")
    page.select_option("select[aria-label='Industry']", "pharma")
    page.select_option("select[aria-label='Stage']", "2")
    rb = download(page, lambda: page.click("button:has-text('Download .eduerp')"), tmp_path)
    info = verify_file(rb)
    assert info["chain_ok"]
    con = sqlite3.connect(rb)
    try:
        st = dict(con.execute("SELECT key, value FROM settings WHERE key IN ('company_name', 'student_id', 'industry')").fetchall())
        assert st == {"company_name": "Catch Up SA", "student_id": "C01112223", "industry": "pharma"}, st
        assert con.execute("SELECT COUNT(*) FROM partner WHERE is_vendor = 1").fetchone()[0] > 0
        assert con.execute("SELECT COUNT(*) FROM reorder_rule").fetchone()[0] == 0  # stage 2: ERP set-up not done
    finally:
        con.close()
    assert not page.errors, page.errors
