"""Database → Tables (browse the company's tables without SQL) and the
welcome form (the student types the company name), in Chromium, WebKit and
Firefox."""
from erp_helpers import boot, click, create_company, go, js, val


def rows_shown(page):
    return len(page.query_selector_all(".tb-table tbody tr"))


def test_table_browser(page, server):
    boot(page, server + "/", demo=True)
    js(page, "(D.simulateWeeks(S, 2, {}), ctx.refresh())")

    # The app menu opens Tables; every group of tables is listed with its row count.
    go(page, "#/sql/tables")
    page.wait_for_selector("[data-tour='tb-list']")
    listed = page.inner_text("[data-tour='tb-list']")
    for name in ("partner", "sale_order", "invoice", "event_log", "doc_link"):
        assert name in listed, listed
    assert "sql_answer" not in listed
    assert rows_shown(page) == val(page, "SELECT COUNT(*) FROM partner")

    # Money: shown in pesos by default, in cents when unticked.
    go(page, "#/sql/tables/product")
    first_price = val(page, "SELECT sale_price FROM product ORDER BY id LIMIT 1")
    body = page.inner_text(".tb-table tbody tr:first-child")
    assert "$" in body and str(first_price) not in body.split(), body
    page.uncheck("[data-tour='tb-money']")
    page.wait_for_timeout(150)
    assert str(first_price) in page.inner_text(".tb-table tbody tr:first-child").split()
    page.check("[data-tour='tb-money']")

    # Sort by clicking a column header (twice = descending).
    go(page, "#/sql/tables/sale_order")
    page.click(".tb-table th:has-text('number')")
    page.wait_for_timeout(150)
    page.click(".tb-table th:has-text('number')")
    page.wait_for_timeout(150)
    top = page.inner_text(".tb-table tbody tr:first-child td:nth-child(2)")
    assert top == val(page, "SELECT number FROM sale_order ORDER BY number DESC LIMIT 1"), top

    # Follow a foreign key: sale_order.partner_id → the partner row, then back.
    link = page.query_selector(".tb-table tbody tr:first-child a[href*='#/sql/tables/partner?id=']")
    pid = int(link.get_attribute("href").split("=")[-1])
    link.click()
    page.wait_for_function("location.hash.startsWith('#/sql/tables/partner?id=')")
    page.wait_for_selector("[data-tour='tb-refs']")
    assert rows_shown(page) == 1
    refs = page.inner_text("[data-tour='tb-refs']")
    assert "sale_order.partner_id" in refs, refs
    page.click("[data-tour='tb-refs'] a:has-text('sale_order.partner_id')")
    page.wait_for_function(f"location.hash === '#/sql/tables/sale_order?partner_id={pid}'")
    page.wait_for_timeout(150)
    assert rows_shown(page) == val(page, "SELECT COUNT(*) FROM sale_order WHERE partner_id = ?", [pid])
    # The filter chip removes the filter.
    page.click(".chip.active:has-text('partner_id')")
    page.wait_for_function("location.hash === '#/sql/tables/sale_order'")

    # Search: typed key by key, the box keeps the focus while the rows filter.
    go(page, "#/sql/tables/partner")
    page.click(".cp-search")
    page.keyboard.type("V00", delay=60)
    page.wait_for_timeout(200)
    assert page.evaluate("document.activeElement && document.activeElement.classList.contains('cp-search')")
    assert page.input_value(".cp-search") == "V00"
    expected = js(page, "S.val('SELECT COUNT(*) FROM partner WHERE ' + S.all('PRAGMA table_info(partner)').map(c => 'CAST(' + c.name + ' AS TEXT) LIKE ?').join(' OR '), S.all('PRAGMA table_info(partner)').map(() => arg))", "%V00%")
    assert 0 < rows_shown(page) == expected

    # Pages of 50 rows on a long table.
    go(page, "#/sql/tables/event_log")
    n = val(page, "SELECT COUNT(*) FROM event_log")
    assert n > 50
    assert rows_shown(page) == 50
    click(page, "tb-next")
    assert rows_shown(page) == min(50, n - 50)
    assert "51–" in page.inner_text(".tb-pager")

    # "Open in the SQL console" runs the same rows as a query.
    go(page, "#/sql/tables/sale_order?partner_id=%d" % pid)
    click(page, "tb-console")
    page.wait_for_function("location.hash === '#/sql'")
    assert f"WHERE partner_id = {pid}" in page.input_value(".sql-editor")
    page.wait_for_selector("[data-tour='sql-result']")

    # The SQL sets are gone.
    go(page, "#/sql/set/A")
    assert "Page not found" in page.inner_text("#main")
    assert not page.errors, page.errors


def test_welcome_form_typed_company_name(page, server):
    boot(page, server + "/")
    assert not page.query_selector("#w-start")
    # The company name is required.
    page.fill("#w-sid", "A01230000")
    click(page, "w-create")
    page.wait_for_selector(".toast-error", timeout=3000)
    assert not js(page, "ctx.S")
    create_company(page, "A01230000", name="Ana López", industry="pharma", company="  Farmacia Ana SA  ")
    page.wait_for_function("location.hash === '#/import'")
    assert val(page, "SELECT value FROM settings WHERE key = 'company_name'") == "Farmacia Ana SA"
    assert val(page, "SELECT COUNT(*) FROM partner") == 0
    # The raw data is headed with the typed name.
    title = js(page, "D.rawDataWorkbook(D.generateCompany('pharma', 'A01230000', { companyName: D.companyInfo(S).company_name }))['Léeme'][0][0]")
    assert title.startswith("Farmacia Ana SA")
    assert not page.errors, page.errors
