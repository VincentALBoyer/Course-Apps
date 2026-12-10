"""End-to-end tests of EduERP, driven like a student would, in Chromium,
WebKit (Safari's engine) and Firefox:

1. Session 1–3 set-up: create a company, download the three setup
   workbooks, import them (planted errors: column mapping, bad email,
   unknown stage/product/location, min > max fixed in the file), clean the
   data, save, and verify the saved file with Python's sqlite3.
2. Session 4 by hand: opportunity → quotation → order (shortage) →
   replenishment → PO → receipt → delivery → invoice → payment, and the
   vendor bill → payment (three-way match); save, reopen, check.
3. Exports (star schema xlsx, CSV zip, event log) and the instructor checker.
"""
import json
import zipfile

import openpyxl
import pytest

from erp_helpers import (CLEAN_DATA, apply_physical_inventory, boot, click, create_company, download, fix_reorder_rules, download_workbooks, go, import_workbook,
                         js, pipeline_by_hand, save_project, setup_fixers, sql, val, verify_file)


@pytest.fixture
def page(browser):
    ctx = browser.new_context(accept_downloads=True, viewport={"width": 1400, "height": 900})
    pg = ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    yield pg
    ctx.close()


def test_setup_by_import(page, server, tmp_path):
    boot(page, server + "/")
    create_company(page, "A01234567", name="Ana López", industry="furniture")
    page.wait_for_function("location.hash === '#/import/workbooks'")
    files = download_workbooks(page, tmp_path)
    assert files["crm"].name == "A01234567_crm_setup.xlsx"

    # The workbooks are real Excel files with the planted problems.
    wb = openpyxl.load_workbook(files["crm"])
    assert wb.sheetnames == ["README", "Company", "Customers", "Products", "Opportunities"]
    cust = list(wb["Customers"].values)
    assert cust[0][-1] == "company" and any("@@" in str(r[2]) for r in cust[1:])
    assert any(r[3] == "Proposal" for r in wb["Opportunities"].values)
    erp = openpyxl.load_workbook(files["erp"])
    rules = list(erp["ReorderRules"].values)[1:]
    assert any(r[1] > r[2] for r in rules), "planted min > max"

    # Import the three workbooks; the planted problems are met and handled as a student would.
    fx = setup_fixers(page)
    assert import_workbook(page, files["crm"], fx["crm"]) == ["Company", "Customers", "Products", "Opportunities"]
    assert import_workbook(page, files["srm"], fx["srm"]) == ["Suppliers", "ProductsPurchasing", "VendorPrices"]
    fixed = fix_reorder_rules(files["erp"], tmp_path / "A01234567_erp_setup_fixed.xlsx")
    assert import_workbook(page, fixed, fx["erp"]) == ["ProductsInventory", "Stock", "ReorderRules", "PaymentTerms"]

    counts = sql(page, "SELECT (SELECT COUNT(*) FROM partner WHERE is_customer = 1) c, (SELECT COUNT(*) FROM partner WHERE is_vendor = 1) v, (SELECT COUNT(*) FROM product) p, (SELECT COUNT(*) FROM reorder_rule) r, (SELECT COUNT(*) FROM opportunity) o")[0]
    assert counts == {"c": 9, "v": 5, "p": 10, "r": 6, "o": 8}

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


def test_full_pipeline_by_hand(page, server, tmp_path):
    boot(page, server + "/")
    create_company(page, "B07654321", name="Luis Pérez", industry="furniture", level=3)  # catch-up: set-up complete
    page.wait_for_function("location.hash === '#/'")

    ids = pipeline_by_hand(page)
    assert val(page, "SELECT status FROM opportunity WHERE id = ?", [ids["opp"]]) == "won"
    assert val(page, "SELECT COUNT(*) FROM picking WHERE id = ? AND backorder_of IS NULL", [ids["out"]]) == 1

    s4 = {i["label"]: i["ok"] for i in js(page, "D.checkpoints(S).find(c => c.id === 's4').items")}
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
    assert text.splitlines()[0].startswith("file,student_id") and len(text.splitlines()) == 3
    assert not page.errors, page.errors
