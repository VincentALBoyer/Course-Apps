"""Guided labs: the lab files are well formed (EN + ES text, valid checks),
every check query runs, and the panel works in the browser: steps tick
themselves when the student does the work, "Take me there" navigates,
"Done" ticks manual steps — in English and Spanish."""
import json
import re
from pathlib import Path

import pytest

from erp_helpers import boot, click, create_company, download_workbooks, import_workbook, js, setup_fixers, val

LABS = Path(__file__).resolve().parents[2] / "website" / "erp" / "labs"


def lab_files():
    return [json.loads((LABS / f).read_text()) for f in json.loads((LABS / "index.json").read_text())["labs"]]


def test_lab_files_are_well_formed():
    labs = lab_files()
    assert [l["id"] for l in labs] == ["lab1", "lab2", "lab3", "lab4", "lab5"]
    for lab in labs:
        for k in ("title", "intro"):
            assert lab[k]["en"] and lab[k]["es"], (lab["id"], k)
        ids = [s["id"] for s in lab["steps"]]
        assert len(ids) == len(set(ids)), lab["id"]
        for s in lab["steps"]:
            where = f'{lab["id"]}/{s["id"]}'
            assert s["title"]["en"] and s["title"]["es"] and s["text"]["en"] and s["text"]["es"], where
            c = s["check"]
            assert c.get("manual") or c.get("sql") or c.get("route"), where
            if c.get("route"):
                re.compile(c["route"])
            if s.get("route"):
                assert s["route"].startswith("#/"), where
            # placeholders in both languages are the same
            for field in ("title", "text"):
                assert set(re.findall(r"\{\{\w+\}\}", s[field]["en"])) == set(re.findall(r"\{\{\w+\}\}", s[field]["es"])), where


def test_every_check_query_runs(browser, server):
    page = browser.new_context().new_page()
    boot(page, server + "/", demo=True)
    labs = lab_files()
    bad = js(page, """arg.flatMap((lab) => lab.steps.filter((s) => s.check.sql).map((s) => {
      try { S.val(s.check.sql); return null; } catch (e) { return `${lab.id}/${s.id}: ${e.message}`; } }).filter(Boolean))""", labs)
    assert not bad, bad
    bad_vars = js(page, """arg.flatMap((lab) => Object.entries(lab.vars || {}).map(([k, q]) => { try { S.val(q); return null; } catch (e) { return `${lab.id}.${k}: ${e.message}`; } }).filter(Boolean))""", labs)
    assert not bad_vars, bad_vars
    page.context.close()


@pytest.mark.parametrize("lang", ["en", "es"])
def test_lab_panel_follows_the_student(browser, server, tmp_path, lang):
    ctx = browser.new_context(accept_downloads=True, viewport={"width": 1400, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    boot(page, server + "/", lang=lang)
    create_company(page, "LAB-0001")
    page.wait_for_function("location.hash === '#/import/workbooks'")
    click(page, "btn-lab")
    page.wait_for_selector("[data-tour='pick-lab1']")
    click(page, "pick-lab1")
    page.wait_for_selector("[data-tour='lab-panel']")
    panel = page.inner_text("[data-tour='lab-panel']")
    assert ("Session 1" in panel) if lang == "en" else ("Sesión 1" in panel), panel[:200]
    # step 1 (be on the workbooks page) ticks by itself
    page.wait_for_function("() => window.__erp.ctx.S.val(\"SELECT COUNT(*) FROM lab_progress WHERE lab_id = 'lab1' AND step_id = 'wb'\") === 1")
    # step 2 is manual: the Done button ticks it
    page.click("[data-tour='lab-panel'] li.current button.primary")
    page.wait_for_function("() => window.__erp.ctx.S.val(\"SELECT COUNT(*) FROM lab_progress WHERE lab_id = 'lab1' AND step_id = 'dl'\") === 1")
    # "Take me there" goes to the import page
    page.click("[data-tour='lab-panel'] li.current .row button:first-child")
    page.wait_for_function("location.hash === '#/import'")
    # doing the work ticks the next steps (company, customers, products, opportunities)
    files = download_workbooks(page, tmp_path)
    import_workbook(page, files["crm"], setup_fixers(page)["crm"])
    page.evaluate("location.hash = '#/crm'")
    page.wait_for_function("() => window.__erp.ctx.S.val(\"SELECT COUNT(*) FROM lab_progress WHERE lab_id = 'lab1'\") >= 6")
    done = page.query_selector_all("[data-tour='lab-panel'] li.done")
    assert len(done) >= 6
    assert val(page, "SELECT COUNT(*) FROM lab_progress WHERE lab_id = 'lab1'") >= 6
    assert not errors, errors
    ctx.close()
