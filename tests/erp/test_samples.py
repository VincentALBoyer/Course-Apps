"""The static samples (website/erp/samples/) import cleanly, in every browser:
the furniture demo workbooks, the blank templates (one example row) and a
semicolon CSV saved by Excel with a European locale."""
from pathlib import Path

import pytest

from erp_helpers import boot, create_company, import_workbook, sql

SAMPLES = Path(__file__).resolve().parents[2] / "website" / "erp" / "samples"


@pytest.fixture
def page(browser):
    ctx = browser.new_context(viewport={"width": 1400, "height": 900})
    pg = ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    yield pg
    ctx.close()


@pytest.mark.parametrize("kind", ["furniture_demo", "template"])
def test_sample_workbooks_import_cleanly(page, server, kind):
    boot(page, server + "/")
    create_company(page, f"SAMPLE-{kind}")
    for part in ["crm", "srm", "erp"]:
        sheets = import_workbook(page, SAMPLES / f"{kind}_{part}_setup.xlsx")  # no fixer: must be valid as is
        assert len(sheets) >= 3, sheets
    n = sql(page, "SELECT (SELECT COUNT(*) FROM partner WHERE is_customer = 1) c, (SELECT COUNT(*) FROM partner WHERE is_vendor = 1) v, (SELECT COUNT(*) FROM product) p")[0]
    assert n == ({"c": 8, "v": 5, "p": 10} if kind == "furniture_demo" else {"c": 1, "v": 1, "p": 1}), n
    assert not page.errors, page.errors


def test_semicolon_csv(page, server):
    boot(page, server + "/")
    create_company(page, "SAMPLE-CSV")
    import_workbook(page, SAMPLES / "Customers_semicolon.csv")
    rows = sql(page, "SELECT code, name, segment FROM partner WHERE is_customer = 1 ORDER BY code")
    assert len(rows) == 8 and rows[0]["code"] == "C001" and "SA de CV" in rows[0]["name"]
    assert all("Ã" not in r["name"] for r in rows), "UTF-8 decoded as Latin-1"
    assert not page.errors, page.errors
