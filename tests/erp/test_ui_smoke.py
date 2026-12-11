"""Every screen of EduERP renders without error, in English and Spanish,
in Chromium, WebKit and Firefox — before and after simulating 3 weeks.
In Spanish, no visible text may still be an English string that has a
Spanish translation (catches t() calls missed in a view)."""
import pytest

from erp_helpers import boot, go, js

ROUTES = ["#/", "#/crm", "#/crm/list", "#/crm/customers", "#/crm/dashboard", "#/crm/opportunity/1", "#/sales", "#/sales/dashboard",
          "#/inventory", "#/inventory/transfers?type=out", "#/inventory/transfers?type=in", "#/inventory/replenishment", "#/inventory/count",
          "#/inventory/rules", "#/inventory/dashboard", "#/purchase", "#/purchase/vendors", "#/purchase/prices", "#/purchase/compare",
          "#/purchase/kraljic", "#/purchase/scorecard", "#/purchase/dashboard", "#/invoicing", "#/invoicing/bills", "#/invoicing/payments",
          "#/invoicing/match", "#/contacts", "#/contacts/new?type=customer", "#/contacts/new?type=vendor", "#/contacts/1", "#/products",
          "#/products/quality", "#/products/1", "#/kpi", "#/reports", "#/reports/export", "#/flow", "#/sql", "#/sql/tables", "#/sql/tables/sale_order", "#/sql/tables/partner?id=1", "#/sql/tables/event_log",
          "#/import", "#/import/customers", "#/import/products_sales", "#/import/vendor_prices", "#/import/stock", "#/import/history", "#/labs", "#/incidents", "#/deliverable", "#/deliverable/decisions",
          "#/hood", "#/hood/chain", "#/hood/edi", "#/settings"]
DOCS = ["#/sales/order/1", "#/inventory/picking/1", "#/purchase/order/1", "#/invoicing/invoice/1", "#/invoicing/invoice/2"]
# Same word in both languages (or a code/name).
SAME = {"Actor", "IVA %", "IVA (16 %)", "Manual", "Net Promoter Score", "Pipeline", "Subtotal", "Total", "CRM", "SQL", "KPI", "DIO", "DSO", "DPO", "RFC", "Auto", "Kanban", "—"}

UNTRANSLATED = """async (same) => {
  if (!window.__ES) window.__ES = (await import('./js/core/i18n_es.js?v=dev')).ES;
  const ES = window.__ES, out = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    const s = n.nodeValue.trim();
    if (s.length > 2 && ES[s] !== undefined && ES[s] !== s && !same.includes(s) && !n.parentElement.closest('pre, code, textarea, .no-i18n, script, style')) out.push(s);
  }
  return out;
}"""


def problems(page, lang):
    bad = []
    err = page.query_selector("#main .alert.error")
    if err and ("could not be shown" in err.inner_text() or "no se pudo mostrar" in err.inner_text()):
        bad.append("render error: " + err.inner_text()[:200])
    text = page.inner_text("#main")[:200]
    if "Page not found" in text or "Página no encontrada" in text:
        bad.append("not found")
    if lang == "es":
        left = page.evaluate(UNTRANSLATED, sorted(SAME))
        if left:
            bad.append(f"untranslated: {sorted(set(left))}")
    return bad


@pytest.mark.parametrize("lang", ["en", "es"])
def test_every_screen(browser, server, lang):
    ctx = browser.new_context(viewport={"width": 1400, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    boot(page, server + "/", lang=lang, demo=True)
    page.wait_for_selector("#main .home")
    failures = {}
    for phase in ("before", "after"):
        if phase == "after":
            js(page, "(D.simulateWeeks(S, 3, {}), ctx.refresh())")
        for r in ROUTES + (DOCS if phase == "after" else []):
            go(page, r)
            p = problems(page, lang)
            if p:
                failures[f"{phase} {r}"] = p
    ctx.close()
    assert not failures, failures
    assert not errors, errors
