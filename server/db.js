const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  migrate(db);
  return db;
}

// Columns added after the first release. Each is added once if missing.
function migrate(db) {
  const add = (table, col, def, after) => {
    if (db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(table, col)) return;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    if (after) db.exec(after);
  };
  // Activity plan: group (block/floor), planned quantity and dates, optional rate and DAR code.
  add('activities', 'grp', "TEXT DEFAULT ''");
  add('activities', 'seq', 'INTEGER DEFAULT 0');
  add('activities', 'planned_qty', 'REAL DEFAULT 0');
  add('activities', 'start_day', 'TEXT');
  add('activities', 'finish_day', 'TEXT');
  add('activities', 'rate', 'REAL');
  add('activities', 'dar_code', "TEXT DEFAULT ''");
  // done_qty = opening_qty (work done before daily entries began) + all daily progress.
  add('activities', 'opening_qty', 'REAL DEFAULT 0', 'UPDATE activities SET opening_qty = COALESCE(done_qty, 0)');
  add('sites', 'work_days', "TEXT DEFAULT '1111110'"); // Mon..Sun, 1 = working day
}

module.exports = { open };
