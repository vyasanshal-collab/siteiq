-- SiteIQ internal app schema (SQLite). Money columns are REAL rupees.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  lat REAL, lng REAL,                -- site centre for the attendance geo-fence
  radius_m INTEGER DEFAULT 250,      -- geo-fence radius in metres
  tolerance_pct REAL DEFAULT 3,      -- material variance tolerance
  expense_auto_limit REAL DEFAULT 2000,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('material','labour','service')),
  phone TEXT DEFAULT '',
  gstin TEXT DEFAULT '',
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  mobile TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','pm','engineer','store','supplier','client')),
  vendor_id INTEGER REFERENCES vendors(id),   -- required for role 'supplier'
  active INTEGER DEFAULT 1,
  failed_logins INTEGER DEFAULT 0,
  locked_until TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_sites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, site_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS site_items (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  opening_qty REAL DEFAULT 0,
  min_qty REAL DEFAULT 0,
  PRIMARY KEY (site_id, item_id)
);

CREATE TABLE IF NOT EXISTS pos (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  po_no TEXT NOT NULL,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  po_date TEXT,
  active INTEGER DEFAULT 1,
  UNIQUE (site_id, po_no)
);
CREATE TABLE IF NOT EXISTS po_lines (
  id INTEGER PRIMARY KEY,
  po_id INTEGER NOT NULL REFERENCES pos(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL,
  rate REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  name TEXT NOT NULL,
  boq_ref TEXT DEFAULT '',
  unit TEXT NOT NULL,
  done_qty REAL DEFAULT 0,
  active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS activity_norms (
  id INTEGER PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  norm REAL NOT NULL                 -- item units per activity unit
);

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,               -- random id, also the file name
  kind TEXT NOT NULL CHECK (kind IN ('challan','expense','enrol','checkin')),
  site_id INTEGER,
  path TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS grn (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL,
  po_id INTEGER REFERENCES pos(id),
  vendor_id INTEGER REFERENCES vendors(id),
  vehicle TEXT DEFAULT '',
  photo_id TEXT REFERENCES photos(id),
  day TEXT NOT NULL,                 -- IST calendar date of the receipt
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  client_id TEXT UNIQUE              -- idempotency key from offline queue
);

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL,
  activity_id INTEGER NOT NULL REFERENCES activities(id),
  issued_to TEXT DEFAULT '',
  day TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  client_id TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS entry_edits (
  id INTEGER PRIMARY KEY,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('grn','issue')),
  entry_id INTEGER NOT NULL,
  site_id INTEGER NOT NULL,
  from_qty REAL, to_qty REAL,
  from_vehicle TEXT, to_vehicle TEXT,
  reason TEXT NOT NULL,
  edited_by INTEGER NOT NULL REFERENCES users(id),
  edited_at TEXT DEFAULT (datetime('now')),
  day TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gangs (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),   -- labour supplier
  trade TEXT NOT NULL,
  planned INTEGER DEFAULT 0,          -- requested headcount per day
  activity_id INTEGER REFERENCES activities(id),
  norm REAL,                          -- output per worker-day
  norm_unit TEXT DEFAULT '',
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS workers (
  id INTEGER PRIMARY KEY,
  gang_id INTEGER NOT NULL REFERENCES gangs(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  face_id TEXT,                       -- face record id in the face provider
  enrol_photo_id TEXT REFERENCES photos(id),
  id_checked TEXT DEFAULT '',         -- e.g. 'Aadhaar xxxx 4821' (never the full number)
  consent_at TEXT,                    -- when written consent for face attendance was recorded
  enrolled_by INTEGER REFERENCES users(id),
  enrolled_at TEXT,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  day TEXT NOT NULL,
  time_in TEXT NOT NULL,              -- ISO timestamp of capture
  device TEXT NOT NULL CHECK (device IN ('engineer','supplier','gate')),
  photo_id TEXT REFERENCES photos(id),
  similarity REAL,
  lat REAL, lng REAL, accuracy_m REAL, distance_m REAL,
  status TEXT NOT NULL CHECK (status IN ('verified','rejected')),
  reject_reason TEXT,
  review TEXT DEFAULT 'none' CHECK (review IN ('none','to_review','ok','rejected')),
  reviewed_by INTEGER REFERENCES users(id),
  late_sync INTEGER DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  client_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS att_day ON attendance(site_id, day);

CREATE TABLE IF NOT EXISTS outputs (
  gang_id INTEGER NOT NULL REFERENCES gangs(id),
  day TEXT NOT NULL,
  qty REAL NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (gang_id, day)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  photo_id TEXT REFERENCES photos(id),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  day TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  client_id TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  po_id INTEGER NOT NULL REFERENCES pos(id),
  invoice_no TEXT NOT NULL,
  invoice_date TEXT,
  status TEXT NOT NULL DEFAULT 'to_check' CHECK (status IN ('to_check','approved','on_hold','rejected')),
  approved_amount REAL,
  note TEXT DEFAULT '',
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (vendor_id, invoice_no)
);
CREATE TABLE IF NOT EXISTS bill_lines (
  id INTEGER PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  approved_qty REAL                   -- set when the bill is approved
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  detail TEXT,
  at TEXT DEFAULT (datetime('now'))
);

-- CPWD Delhi Analysis of Rates (DAR): reference rates with their analysis. Read-only for engineers/admins.
CREATE TABLE IF NOT EXISTS dar_editions (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, source TEXT, imported_at TEXT NOT NULL DEFAULT (datetime('now')), item_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dar_items (
  id INTEGER PRIMARY KEY, edition_id INTEGER NOT NULL REFERENCES dar_editions(id) ON DELETE CASCADE,
  code TEXT NOT NULL, chapter TEXT, description TEXT NOT NULL, unit TEXT, rate REAL,
  basis_qty REAL, basis_unit TEXT, page TEXT,
  UNIQUE (edition_id, code)
);
CREATE INDEX IF NOT EXISTS dar_items_code ON dar_items(code);
CREATE TABLE IF NOT EXISTS dar_lines (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES dar_items(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  section TEXT, code TEXT, description TEXT, unit TEXT, qty REAL, rate REAL, amount REAL
);
CREATE INDEX IF NOT EXISTS dar_lines_item ON dar_lines(item_id, seq);
CREATE VIRTUAL TABLE IF NOT EXISTS dar_fts USING fts5(code, description, chapter, content='dar_items', content_rowid='id', tokenize='unicode61');

-- Construction planning: daily progress, manpower deployed and targets per activity.
-- (Plan columns on activities are added by db.js for older databases.)
CREATE TABLE IF NOT EXISTS progress (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  activity_id INTEGER NOT NULL REFERENCES activities(id),
  day TEXT NOT NULL,
  qty REAL NOT NULL,                  -- work done that day, in the activity's unit
  remarks TEXT DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT DEFAULT (datetime('now')),
  client_id TEXT UNIQUE,
  UNIQUE (activity_id, day)
);
CREATE INDEX IF NOT EXISTS progress_site_day ON progress(site_id, day);
CREATE TABLE IF NOT EXISTS deployment (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  activity_id INTEGER NOT NULL REFERENCES activities(id),
  day TEXT NOT NULL,
  gang_id INTEGER NOT NULL DEFAULT 0,  -- 0 = own staff / departmental labour
  trade TEXT NOT NULL,
  workers REAL NOT NULL,               -- man-days (half day = 0.5)
  UNIQUE (activity_id, day, gang_id, trade)
);
CREATE INDEX IF NOT EXISTS deployment_site_day ON deployment(site_id, day);
CREATE TABLE IF NOT EXISTS targets (
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (period IN ('week','month')),
  start_day TEXT NOT NULL,             -- Monday of the week, or 1st of the month
  qty REAL NOT NULL,
  set_by INTEGER REFERENCES users(id),
  PRIMARY KEY (activity_id, period, start_day)
);
