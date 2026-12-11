"""Shared fixtures for the EduERP tests: a static file server over the repo
root, and Playwright browsers (Chromium, WebKit = Safari's engine, Firefox).

Run from the repo root:
    python3 -m venv .venv-erp && .venv-erp/bin/pip install playwright pytest openpyxl
    .venv-erp/bin/playwright install chromium webkit firefox
    .venv-erp/bin/pytest tests/erp -q
"""
import functools
import http.server
import os
import socketserver
import threading
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BROWSERS = [b.strip() for b in os.environ.get("ERP_BROWSERS", "chromium,webkit,firefox").split(",") if b.strip()]


class _Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm", ".js": "text/javascript", ".json": "application/json"}

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


@pytest.fixture(scope="session")
def server():
    handler = functools.partial(_Quiet, directory=str(ROOT))
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


@pytest.fixture(scope="session")
def pw():
    with sync_playwright() as p:
        yield p


@pytest.fixture(params=BROWSERS)
def browser(request, pw):
    b = getattr(pw, request.param).launch()
    yield b
    b.close()


@pytest.fixture
def page(browser):
    """A fresh browser context; page.errors collects uncaught page errors."""
    ctx = browser.new_context(accept_downloads=True, viewport={"width": 1400, "height": 900})
    pg = ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    yield pg
    ctx.close()
