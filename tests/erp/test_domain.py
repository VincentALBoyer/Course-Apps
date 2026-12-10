"""Runs the JavaScript domain tests (tests/erp/domain.test.js) in each browser."""


def test_domain(server, browser):
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"{server}/tests/erp/runner.html")
    page.wait_for_function("window.__results !== undefined || document.getElementById('out').textContent.includes('Error')", timeout=300_000)
    results = page.evaluate("window.__results") or []
    assert not errors, errors
    assert results, "no test results"
    failed = [r for r in results if not r["ok"]]
    for r in failed:
        print(f"\n✗ {r['name']}\n{r['error']}")
    print(f"\n{browser.browser_type.name}: {len(results) - len(failed)}/{len(results)} domain tests passed")
    assert not failed, [r["name"] for r in failed]
