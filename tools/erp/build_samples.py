"""Build the static sample files of EduERP (website/erp/samples/) with the
app's own generator, so they always match what the app imports:

  furniture_demo_raw_data.xlsx            the demo company's raw data (old spreadsheets, with the planted errors): practice material
  templates/template_<import>.xlsx|.csv   the blank import template of each section (header row + Guideline sheet)
  example_filled/<import>.xlsx            the demo's raw data moved into the templates, clean: a worked example
  Customers_semicolon.csv                 a CSV as Excel writes it with a Spanish/European locale (; separator, UTF-8 BOM)

The .xlsx files get a bold, frozen header row, filters and drop-down lists
(openpyxl), which the in-app download (SheetJS) cannot add.

Run from the repo root:  .venv-erp/bin/python tools/erp/build_samples.py
"""
import functools
import http.server
import socketserver
import threading
from pathlib import Path

import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "website" / "erp" / "samples"

LISTS = {  # sheet → {column header: allowed values}
    "Customers": {"lifecycle_stage": "prospect,active,at_risk,lost", "payment_term": "IMM,15D,30D,45D,60D,90D"},
    "Opportunities": {"stage": "New,Qualified,Proposition,Won"},
    "Suppliers": {"kraljic_impact": "1,2,3,4,5", "kraljic_risk": "1,2,3,4,5", "payment_term": "IMM,15D,30D,45D,60D,90D"},
    "Products": {"can_sell": "1,0"},
    "ProductsPurchasing": {"can_purchase": "1,0"},
    "ProductsInventory": {"track_inventory": "1,0", "cost_method": "standard"},
    "ReorderRules": {"auto": "1,0"},
}


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm", ".js": "text/javascript"}

    def log_message(self, *a):
        pass


def polish(path):
    wb = openpyxl.load_workbook(path)
    head_fill = PatternFill("solid", fgColor="D9F2EF")
    for ws in wb.worksheets:
        if ws.title in ("Guideline", "Léeme"):
            ws["A1"].font = Font(bold=True, size=13)
            ws.column_dimensions["A"].width = 22 if ws.title == "Guideline" else 140
            if ws.title == "Guideline":
                for c in ws[5]:
                    c.font = Font(bold=True)
                    c.fill = head_fill
                for col, w in zip("BCDE", (30, 10, 70, 28)):
                    ws.column_dimensions[col].width = w
            continue
        for c in ws[1]:
            c.font = Font(bold=True)
            c.fill = head_fill
        ws.freeze_panes = "A2"
        if ws.max_row > 1:
            ws.auto_filter.ref = ws.dimensions
        heads = {c.value: c.column_letter for c in ws[1]}
        for col, values in LISTS.get(ws.title, {}).items():
            if col in heads:
                dv = DataValidation(type="list", formula1=f'"{values}"', allow_blank=True, showErrorMessage=True,
                                    errorTitle="EduERP", error=f"Use one of: {values}")
                dv.add(f"{heads[col]}2:{heads[col]}500")
                ws.add_data_validation(dv)
    wb.save(path)


def main():
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}/website/erp/"
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page()
        page.goto(base + "#/")
        page.wait_for_function("window.__erp && window.XLSX")
        data = page.evaluate("""async () => {
          const { D } = window.__erp;
          const { workbookBytes } = await import('./js/ui/xlsx.js?v=dev');
          const { toCSV } = await import('./js/core/util.js?v=dev');
          const demo = D.demoDataset();
          const out = { 'furniture_demo_raw_data.xlsx': Array.from(workbookBytes(D.rawDataWorkbook(demo))) };
          const filled = D.templateData(demo);
          for (const id of D.IMPORT_ORDER) {
            const tpl = D.templateSheets(null, id);
            out[`templates/template_${id}.xlsx`] = Array.from(workbookBytes(tpl));
            out[`templates/template_${id}.csv`] = Array.from(new TextEncoder().encode(toCSV([], Object.values(tpl)[0][0])));
            out[`example_filled/${id}.xlsx`] = Array.from(workbookBytes({ [D.ENTITIES[id].sheet]: filled[id] }));
          }
          // Excel with a Spanish locale saves "CSV" with ; and (from "CSV UTF-8") a BOM.
          const cust = filled.customers;
          const csv = '\\ufeff' + cust.map((r) => r.map((v) => { const s = String(v ?? ''); return /[;"\\r\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(';')).join('\\r\\n') + '\\r\\n';
          out['Customers_semicolon.csv'] = Array.from(new TextEncoder().encode(csv));
          return out;
        }""")
        b.close()
    for old in list(OUT.glob("*_setup.xlsx")):
        old.unlink()  # the former per-session workbooks
    for name, arr in data.items():
        path = OUT / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(bytes(arr))
        if name.endswith(".xlsx"):
            polish(path)
        print("wrote", path.relative_to(ROOT), path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
