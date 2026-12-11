# Optimization Minigames website

Static (HTML/CSS/JavaScript) versions of the classroom minigames, published
on GitHub Pages at **https://vincentalboyer.github.io/Course-Apps/**.

Everything runs in each student's browser, so a whole class playing at once
puts no load on any server. There is nothing to install and no sign-in.

| Path | Game | Ported from |
|---|---|---|
| `/` | Home page with a card for each game | — |
| `/peak-and-valley/` | ⛰️ Peak and Valley | [`ExhaustiveVsLocalSearch_App`](../streamlit-apps/ExhaustiveVsLocalSearch_App) |
| `/binpacking/` | 📦 Greedy Bin Packing | [`Greedy_BinPacking_App`](../Greedy_BinPacking_App) |
| `/tabu-search/` | 🔀 Tabu Search: The Grid Game | [`TabuSearch_GridGame_App`](../streamlit-apps/TabuSearch_GridGame_App) |
| `/ga-wordgame/` | 🧬 GA Word Game | [`GA_WordGame_App`](../streamlit-apps/GA_WordGame_App) |
| `/ant-colony/` | 🐜 Ant Colony: The Pheromone Trail | — (HTML only) |
| `/queueing/` | ☕ Queue Lab (queueing theory) | — (HTML only) |
| `/erp/` | 🏭 EduERP (teaching ERP, EN/ES) | — (HTML only); see [EduERP](#eduerp) below |

Home page links ending in `#game`, `#challenge` or `#scoring` (the old bin
packing links) open that mode of `/binpacking/`.

## Same game codes as the Streamlit apps

A game code (or seed) gives the same game here as in the Streamlit version:

- **Bin packing, GA, Tabu:** `shared/rng.js` is an exact port of Python's
  `random.Random`, including `choice`, `choices`, `sample` and `randint`.
  The page also reproduces Python's `round()` and its compensated float
  `sum()`. Instances, starting populations and grids match bit for bit.
- **Peak and Valley:** `shared/rng.js` also ports NumPy's `SeedSequence`,
  `PCG64` and `Generator.uniform` / `.normal`. Uniform draws are
  bit-identical. Normal draws differ by about 1e-11 because NumPy's
  ziggurat tables are slightly different. Across 1,500 test landscapes, the
  global minimum, local minima, shown values and scores were all identical.

## Layout

```
website/
  index.html            home page
  shared/               used by every game
    base.css            theme tokens (light/dark), layout, controls
    ui.js               light/dark toggle, toasts, tables, Plotly helper
    rng.js, sha256.js   Python/NumPy-compatible random numbers, code → seed
    vendor/             Plotly basic 2.35.2, SheetJS 0.20.3, sql.js 1.17.0 (no CDN needed)
  <game>/index.html     one folder per game, with its own js/ and css/
```

There is no build step. To try it locally, run the following from the repo
root, then open http://localhost:8000:

```bash
python3 -m http.server -d website 8000
```

Asset links end in `?v=dev`. The deploy replaces that with the commit hash
(in every `.html` page and in EduERP's JavaScript modules, which import each
other with `?v=dev`), so browsers never mix an old cached page with new scripts.

## Deployment

`.github/workflows/pages.yml` publishes this folder whenever a change to it
is pushed to `main`. Pages lets browsers cache files for up to 10 minutes,
so publish updates at least 10 minutes before a class.

## Differences from the Streamlit versions

- **Peak and Valley** is the new name of "Exhaustive vs. Local Search". Its
  "Your result" ring is now visible on the debrief chart (it was drawn
  transparent).
- **Bin packing:** the Game's final report has no strategy text box and no
  `.txt` download.
- **All games:**
  - Timers tick live.
  - A light/dark switch sits in the top bar. The page starts from the system
    setting, and each browser remembers its own choice.
  - The page warns before you leave in the middle of a game.
- **GA and Tabu:** auto-play animates in the browser. Tabu keeps the reason
  auto-play stopped (deadlock or cycling) on screen.
- Drag and drop (bin packing) needs a mouse or trackpad. Click-based games
  (GA, Tabu, Peak and Valley) also work on tablets and phones.

## EduERP

`/erp/` is a small but real ERP for the operations / supply chain course.
Each student builds and runs their own company (CRM → SRM → ERP set-up →
full order-to-cash and procure-to-pay pipeline → data and Power BI), in
English or Spanish. As with a real ERP roll-out, the company starts empty:
the student moves their raw data (the company's old spreadsheets, with
other column names, other formats and planted errors) into each section's
import template and imports it from that section's ⬆ Import button. The whole company is one SQLite file (`.eduerp`) that
the student saves on their computer: nothing is sent to a server.

```
erp/
  index.html            the app (vanilla ES modules, no build step)
  guide.html            student set-up guide, Windows & macOS, EN/ES
  checker.html          instructor checker: grade many .eduerp files at once
  js/core/              SQLite store (sql.js), schema, i18n (i18n_es.js = Spanish), utils
  js/domain/            business logic, no DOM: sales, inventory, purchase, invoicing,
                        CRM, replenishment, KPIs, simulation, import + templates, labs…
  js/ui/                screens (views/), components, routes, guided-lab panel
  labs/*.json           guided labs (EN/ES text, checks in SQL): editable without code
  samples/              demo raw data, blank import templates, a worked example (built by tools/erp/build_samples.py)
```

- **Same data for the same student:** the industry + student ID seed the
  generator, so every student gets their own raw data, and the instructor
  can rebuild a student's company at any set-up stage (checker page). The
  company name is typed by the student.
- **Database view:** Database → Tables browses every table (sort, search,
  follow foreign keys both ways) without SQL; a read-only SQL console is
  there for the curious. Students are not graded on SQL: the deliverable
  is the saved company file.
- **Saving:** Chrome/Edge save in place (File System Access API);
  Safari/Firefox download a new copy at each save. The last state is also
  kept in the browser (IndexedDB) as a safety net.
- **Integrity:** every command runs in one SQLite transaction and appends to
  a hash-chained event log; the checker flags edited and copied files.
- **Instructor material** (a fully configured solution file, reference
  files at each set-up stage, the filled templates) lives in `/instructor/` at the repo root, which is git-ignored and
  never published.

Tests (from the repo root; Python 3 with Playwright):

```bash
python3 -m venv .venv-erp && .venv-erp/bin/pip install playwright pytest openpyxl
.venv-erp/bin/playwright install chromium webkit firefox
.venv-erp/bin/pytest tests/erp -q        # domain, every screen EN/ES, end-to-end, samples × 3 browsers
```
