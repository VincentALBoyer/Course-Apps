"""The static samples (website/erp/samples/) work, in every browser:
the blank templates map every column by themselves, the worked example
(the demo's raw data moved into the templates) imports cleanly section by
section, and a semicolon CSV saved by Excel with a European locale imports."""
from pathlib import Path

import openpyxl
import pytest

from erp_helpers import IMPORT_ORDER, boot, click, create_company, import_file, open_import, sql

SAMPLES = Path(__file__).resolve().parents[2] / "website" / "erp" / "samples"


def test_sample_files_exist():
    raw = openpyxl.load_workbook(SAMPLES / "furniture_demo_raw_data.xlsx")
    assert raw.sheetnames[0] == "Léeme" and "Clientes" in raw.sheetnames and "Lista de precios" in raw.sheetnames
    for ent in IMPORT_ORDER:
        for f in (SAMPLES / "templates" / f"template_{ent}.xlsx", SAMPLES / "templates" / f"template_{ent}.csv", SAMPLES / "example_filled" / f"{ent}.xlsx"):
            assert f.stat().st_size > 0, f
        tpl = openpyxl.load_workbook(SAMPLES / "templates" / f"template_{ent}.xlsx")
        assert tpl.sheetnames[1] == "Guideline"
        head = [c.value for c in tpl.worksheets[0][1]]
        assert (SAMPLES / "templates" / f"template_{ent}.csv").read_text(encoding="utf-8-sig").strip() == ",".join(head)
    assert not list(SAMPLES.glob("*_setup.xlsx")), "the former per-session workbooks are gone"


@pytest.mark.parametrize("kind", ["xlsx", "csv"])
def test_templates_map_every_column(page, server, kind):
    boot(page, server + "/")
    create_company(page, f"SAMPLE-TPL-{kind}")
    for ent in IMPORT_ORDER:
        open_import(page, ent)
        page.set_input_files("[data-tour='import-file']", str(SAMPLES / "templates" / f"template_{ent}.{kind}"))
        page.wait_for_selector("[data-tour='import-mapping']")
        unmapped = page.eval_on_selector_all("[data-tour='import-mapping'] tbody tr.muted td:first-child", "els => els.map(e => e.innerText)")
        assert not unmapped, (ent, unmapped)
        click(page, "import-cancel")
    assert not page.errors, page.errors


def test_worked_example_imports_cleanly(page, server):
    boot(page, server + "/")
    create_company(page, "SAMPLE-EXAMPLE")
    for ent in IMPORT_ORDER:
        import_file(page, ent, SAMPLES / "example_filled" / f"{ent}.xlsx")  # no fixer: must be valid as is
    n = sql(page, "SELECT (SELECT COUNT(*) FROM partner WHERE is_customer = 1) c, (SELECT COUNT(*) FROM partner WHERE is_vendor = 1) v, (SELECT COUNT(*) FROM product) p, (SELECT COUNT(*) FROM vendor_price) vp, (SELECT COUNT(*) FROM reorder_rule) r")[0]
    assert n["c"] == 8 and n["v"] == 5 and n["p"] == 10 and n["vp"] >= 10 and n["r"] >= 6, n
    assert not page.errors, page.errors


def test_semicolon_csv(page, server):
    boot(page, server + "/")
    create_company(page, "SAMPLE-CSV")
    import_file(page, "customers", SAMPLES / "Customers_semicolon.csv")
    rows = sql(page, "SELECT code, name, segment FROM partner WHERE is_customer = 1 ORDER BY code")
    assert len(rows) == 8 and rows[0]["code"] == "C001" and "SA de CV" in rows[0]["name"]
    assert all("Ã" not in r["name"] for r in rows), "UTF-8 decoded as Latin-1"
    assert not page.errors, page.errors
