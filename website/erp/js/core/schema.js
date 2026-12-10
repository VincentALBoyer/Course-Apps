/* SQLite schema of an EduERP company file. Money is stored in integer
 * cents (MXN), dates as ISO text (yyyy-mm-dd) on the virtual clock.
 * Bump SCHEMA_VERSION and add a step to MIGRATIONS when it changes. */

export const SCHEMA_VERSION = 1;
export const APP_VERSION = "1.0.0";

export const DDL = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE sequence (code TEXT PRIMARY KEY, next INTEGER NOT NULL DEFAULT 1);

-- ── master data ──────────────────────────────────────────────────────────
CREATE TABLE location (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL);
CREATE TABLE payment_term (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, days INTEGER NOT NULL DEFAULT 0);
CREATE TABLE partner (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  email TEXT, phone TEXT, city TEXT, rfc TEXT,
  is_customer INTEGER NOT NULL DEFAULT 0,
  is_vendor INTEGER NOT NULL DEFAULT 0,
  -- customers (CRM)
  segment TEXT,
  lifecycle_stage TEXT CHECK (lifecycle_stage IN ('prospect','active','at_risk','lost') OR lifecycle_stage IS NULL),
  demand_avg_week REAL, demand_cv REAL, payment_delay_days INTEGER,
  customer_term_id INTEGER REFERENCES payment_term(id),
  -- vendors (SRM)
  kraljic_impact INTEGER CHECK (kraljic_impact BETWEEN 1 AND 5 OR kraljic_impact IS NULL),
  kraljic_risk INTEGER CHECK (kraljic_risk BETWEEN 1 AND 5 OR kraljic_risk IS NULL),
  vendor_term_id INTEGER REFERENCES payment_term(id),
  reliability REAL,   -- simulation: probability a receipt arrives on time
  defect_rate REAL,   -- simulation: share of received units rejected at quality check
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual',  -- manual | import | generator
  created_at TEXT
);
CREATE TABLE product (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT,
  uom TEXT NOT NULL DEFAULT 'Units',
  -- sales view
  sale_price INTEGER NOT NULL DEFAULT 0,
  can_sell INTEGER NOT NULL DEFAULT 1,
  demand_weight REAL NOT NULL DEFAULT 1,
  -- purchasing view
  cost INTEGER NOT NULL DEFAULT 0,
  can_purchase INTEGER NOT NULL DEFAULT 1,
  -- inventory view
  track_inventory INTEGER NOT NULL DEFAULT 1,
  cost_method TEXT NOT NULL DEFAULT 'standard',
  view_sales INTEGER NOT NULL DEFAULT 0,
  view_purchase INTEGER NOT NULL DEFAULT 0,
  view_inventory INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT
);
CREATE TABLE vendor_price (
  id INTEGER PRIMARY KEY,
  vendor_id INTEGER NOT NULL REFERENCES partner(id),
  product_id INTEGER NOT NULL REFERENCES product(id),
  price INTEGER NOT NULL,
  min_qty REAL NOT NULL DEFAULT 1,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  UNIQUE (vendor_id, product_id, min_qty)
);
CREATE TABLE reorder_rule (
  id INTEGER PRIMARY KEY,
  product_id INTEGER UNIQUE NOT NULL REFERENCES product(id),
  min_qty REAL NOT NULL,
  max_qty REAL NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,
  snoozed_until TEXT
);
CREATE TABLE stock_quant (
  product_id INTEGER PRIMARY KEY REFERENCES product(id),
  on_hand REAL NOT NULL DEFAULT 0,
  counted REAL            -- physical inventory: counted quantity waiting for "Apply"
);
CREATE TABLE crm_stage (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sequence INTEGER NOT NULL, probability INTEGER NOT NULL DEFAULT 10, is_won INTEGER NOT NULL DEFAULT 0);

-- ── CRM ──────────────────────────────────────────────────────────────────
CREATE TABLE opportunity (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  partner_id INTEGER NOT NULL REFERENCES partner(id),
  expected_revenue INTEGER NOT NULL DEFAULT 0,
  probability INTEGER NOT NULL DEFAULT 10,
  stage_id INTEGER NOT NULL REFERENCES crm_stage(id),
  expected_close TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  lost_reason TEXT,
  created_at TEXT, closed_at TEXT,
  source TEXT NOT NULL DEFAULT 'manual'
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  opportunity_id INTEGER NOT NULL REFERENCES opportunity(id),
  type TEXT NOT NULL, due_date TEXT, summary TEXT, done INTEGER NOT NULL DEFAULT 0
);

-- ── Sales ────────────────────────────────────────────────────────────────
CREATE TABLE sale_order (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  partner_id INTEGER NOT NULL REFERENCES partner(id),
  opportunity_id INTEGER REFERENCES opportunity(id),
  state TEXT NOT NULL DEFAULT 'quotation' CHECK (state IN ('quotation','sent','sale','cancel')),
  order_date TEXT NOT NULL,
  commitment_date TEXT,
  confirmed_at TEXT,
  payment_term_id INTEGER REFERENCES payment_term(id),
  origin TEXT,            -- manual | simulation | edi
  note TEXT
);
CREATE TABLE sale_line (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES sale_order(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES product(id),
  qty REAL NOT NULL,
  unit_price INTEGER NOT NULL,
  discount_pct REAL NOT NULL DEFAULT 0,
  tax_pct REAL NOT NULL DEFAULT 16,
  delivered_qty REAL NOT NULL DEFAULT 0,
  invoiced_qty REAL NOT NULL DEFAULT 0
);

-- ── Inventory ────────────────────────────────────────────────────────────
CREATE TABLE picking (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('out','in')),
  partner_id INTEGER REFERENCES partner(id),
  origin_type TEXT, origin_id INTEGER,
  state TEXT NOT NULL CHECK (state IN ('draft','waiting','ready','done','cancel')),
  scheduled_date TEXT,     -- OUT: commitment date; IN: expected date promised by the vendor
  arrival_date TEXT,       -- IN only: when the truck actually arrives (simulation)
  done_date TEXT,
  backorder_of INTEGER REFERENCES picking(id)
);
CREATE TABLE move (
  id INTEGER PRIMARY KEY,
  picking_id INTEGER NOT NULL REFERENCES picking(id),
  product_id INTEGER NOT NULL REFERENCES product(id),
  demand_qty REAL NOT NULL,
  reserved_qty REAL NOT NULL DEFAULT 0,
  done_qty REAL NOT NULL DEFAULT 0,
  rejected_qty REAL NOT NULL DEFAULT 0,
  sale_line_id INTEGER REFERENCES sale_line(id),
  purchase_line_id INTEGER REFERENCES purchase_line(id),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','done','cancel'))
);
CREATE TABLE stock_snapshot (
  date TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES product(id),
  on_hand REAL NOT NULL, value INTEGER NOT NULL,
  PRIMARY KEY (date, product_id)
);

-- ── Purchase ─────────────────────────────────────────────────────────────
CREATE TABLE purchase_order (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  vendor_id INTEGER NOT NULL REFERENCES partner(id),
  state TEXT NOT NULL DEFAULT 'rfq' CHECK (state IN ('rfq','sent','purchase','cancel')),
  order_date TEXT NOT NULL,
  confirmed_at TEXT,
  expected_date TEXT,
  origin TEXT,
  note TEXT
);
CREATE TABLE purchase_line (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES purchase_order(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES product(id),
  qty REAL NOT NULL,
  unit_price INTEGER NOT NULL,
  list_price INTEGER,        -- vendor pricelist price when ordered (price variance)
  lead_time_days INTEGER,
  tax_pct REAL NOT NULL DEFAULT 16,
  received_qty REAL NOT NULL DEFAULT 0,
  rejected_qty REAL NOT NULL DEFAULT 0,
  billed_qty REAL NOT NULL DEFAULT 0
);

-- ── Invoicing ────────────────────────────────────────────────────────────
CREATE TABLE invoice (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE,          -- assigned when posted
  type TEXT NOT NULL CHECK (type IN ('out','in')),
  partner_id INTEGER NOT NULL REFERENCES partner(id),
  origin_type TEXT, origin_id INTEGER,
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','posted','cancel')),
  payment_state TEXT NOT NULL DEFAULT 'not_paid' CHECK (payment_state IN ('not_paid','partial','paid')),
  invoice_date TEXT, due_date TEXT,
  amount_untaxed INTEGER NOT NULL DEFAULT 0,
  amount_tax INTEGER NOT NULL DEFAULT 0,
  amount_total INTEGER NOT NULL DEFAULT 0,
  amount_paid INTEGER NOT NULL DEFAULT 0,
  created_at TEXT
);
CREATE TABLE invoice_line (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoice(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES product(id),
  qty REAL NOT NULL,
  unit_price INTEGER NOT NULL,
  tax_pct REAL NOT NULL DEFAULT 16,
  cost INTEGER,                -- product cost at invoicing (margin, COGS)
  sale_line_id INTEGER REFERENCES sale_line(id),
  purchase_line_id INTEGER REFERENCES purchase_line(id)
);
CREATE TABLE payment (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  invoice_id INTEGER NOT NULL REFERENCES invoice(id),
  amount INTEGER NOT NULL,
  date TEXT NOT NULL
);

-- ── system ───────────────────────────────────────────────────────────────
CREATE TABLE event_log (
  id INTEGER PRIMARY KEY,
  ts_virtual TEXT NOT NULL,
  ts_real TEXT NOT NULL,
  command TEXT NOT NULL,
  doc_type TEXT, doc_id INTEGER, doc_number TEXT,
  message TEXT NOT NULL,
  payload_json TEXT,
  tables_json TEXT,
  actor TEXT NOT NULL DEFAULT 'user',   -- user | simulation | import | scenario
  prev_hash TEXT, hash TEXT
);
CREATE TABLE doc_link (
  id INTEGER PRIMARY KEY,
  from_type TEXT NOT NULL, from_id INTEGER NOT NULL,
  to_type TEXT NOT NULL, to_id INTEGER NOT NULL,
  relation TEXT NOT NULL,
  created_at TEXT,
  UNIQUE (from_type, from_id, to_type, to_id, relation)
);
CREATE TABLE nps_response (
  id INTEGER PRIMARY KEY,
  partner_id INTEGER NOT NULL REFERENCES partner(id),
  sale_order_id INTEGER REFERENCES sale_order(id),
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10),
  date TEXT NOT NULL,
  reason TEXT
);
CREATE TABLE scheduled_event (
  id INTEGER PRIMARY KEY,
  on_date TEXT NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT,
  source TEXT,
  done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE decision_log (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  topic TEXT NOT NULL,
  doc_type TEXT, doc_id INTEGER,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL
);
CREATE TABLE sql_answer (
  set_id TEXT NOT NULL, question_id TEXT NOT NULL,
  query TEXT NOT NULL, saved_at TEXT NOT NULL,
  PRIMARY KEY (set_id, question_id)
);
CREATE TABLE challenge (
  id INTEGER PRIMARY KEY,
  pack_id TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  applied_on TEXT NOT NULL,
  roles_json TEXT,
  questions_json TEXT
);
CREATE TABLE challenge_answer (
  challenge_id INTEGER NOT NULL REFERENCES challenge(id),
  question_id TEXT NOT NULL,
  answer TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (challenge_id, question_id)
);
CREATE TABLE lab_progress (
  lab_id TEXT NOT NULL, step_id TEXT NOT NULL, done_at TEXT NOT NULL,
  PRIMARY KEY (lab_id, step_id)
);
CREATE TABLE import_log (
  id INTEGER PRIMARY KEY,
  ts_virtual TEXT, ts_real TEXT, entity TEXT NOT NULL, file_name TEXT,
  rows_imported INTEGER, rows_skipped INTEGER
);
CREATE TABLE edi_message (
  id INTEGER PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  msg_type TEXT NOT NULL, doc_type TEXT, doc_id INTEGER,
  counterpart TEXT, payload_json TEXT NOT NULL, ts_virtual TEXT
);

CREATE INDEX ix_move_picking ON move(picking_id);
CREATE INDEX ix_move_product ON move(product_id, state);
CREATE INDEX ix_sale_line_order ON sale_line(order_id);
CREATE INDEX ix_purchase_line_order ON purchase_line(order_id);
CREATE INDEX ix_invoice_line_invoice ON invoice_line(invoice_id);
CREATE INDEX ix_event_doc ON event_log(doc_type, doc_id);
CREATE INDEX ix_link_from ON doc_link(from_type, from_id);
CREATE INDEX ix_link_to ON doc_link(to_type, to_id);
CREATE INDEX ix_picking_origin ON picking(origin_type, origin_id);
CREATE INDEX ix_invoice_origin ON invoice(origin_type, origin_id);
CREATE INDEX ix_vendor_price_product ON vendor_price(product_id);
`;

export const DEFAULT_STAGES = [
  { name: "New", sequence: 1, probability: 10, is_won: 0 },
  { name: "Qualified", sequence: 2, probability: 30, is_won: 0 },
  { name: "Proposition", sequence: 3, probability: 60, is_won: 0 },
  { name: "Won", sequence: 4, probability: 100, is_won: 1 },
];
export const DEFAULT_TERMS = [
  { code: "IMM", name: "Immediate payment", days: 0 },
  { code: "15D", name: "15 days", days: 15 },
  { code: "30D", name: "30 days", days: 30 },
  { code: "45D", name: "45 days", days: 45 },
  { code: "60D", name: "60 days", days: 60 },
];

/** Steps from version n-1 to n. Each receives the Store. */
const MIGRATIONS = {
  // 2: (S) => S.db.run("ALTER TABLE ..."),
};

/** Create the schema in an empty database, or upgrade an older file. */
export function migrate(S) {
  const hasSettings = S.get("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'");
  if (!hasSettings) {
    S.db.exec(DDL);
    S.db.run("INSERT INTO settings(key, value) VALUES ('schema_version', ?)", [String(SCHEMA_VERSION)]);
    return;
  }
  let v = Number(S.setting("schema_version", "1"));
  if (v > SCHEMA_VERSION) throw new Error(`This file was saved by a newer EduERP (schema ${v}). Reload the page to get the latest version.`);
  while (v < SCHEMA_VERSION) {
    v++;
    if (MIGRATIONS[v]) MIGRATIONS[v](S);
    S.setSetting("schema_version", v);
  }
}
