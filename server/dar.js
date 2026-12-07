// Loads CPWD Delhi Analysis of Rates (DAR) data into the database.
// Input is JSON: { edition, source?, items: [{ code, chapter?, description, unit?, rate?, basis_qty?, basis_unit?, page?,
//   lines?: [{ section?, code?, description, unit?, qty?, rate?, amount? }] }] }
// Importing an edition again replaces it completely.
const fs = require('fs');
const path = require('path');

const num = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const txt = (v, max = 4000) => (v == null ? null : String(v).replace(/\s+/g, ' ').trim().slice(0, max) || null);

function importDar(db, data) {
  if (!data || !txt(data.edition) || !Array.isArray(data.items)) throw new Error('DAR file must have "edition" and "items".');
  const edition = txt(data.edition, 80);
  const seen = new Set();
  const items = data.items.filter(it => {
    const code = txt(it && it.code, 40), d = txt(it && it.description);
    if (!code || !d || seen.has(code)) return false;
    seen.add(code); return true;
  });
  return db.transaction(() => {
    const old = db.prepare('SELECT id FROM dar_editions WHERE name = ?').get(edition);
    if (old) {
      db.prepare(`INSERT INTO dar_fts(dar_fts, rowid, code, description, chapter) SELECT 'delete', id, code, description, coalesce(chapter,'') FROM dar_items WHERE edition_id = ?`).run(old.id);
      db.prepare('DELETE FROM dar_editions WHERE id = ?').run(old.id);
    }
    const ed = db.prepare('INSERT INTO dar_editions (name, source, item_count) VALUES (?,?,?)').run(edition, txt(data.source, 300), items.length).lastInsertRowid;
    const insItem = db.prepare('INSERT INTO dar_items (edition_id, code, chapter, description, unit, rate, basis_qty, basis_unit, page) VALUES (?,?,?,?,?,?,?,?,?)');
    const insFts = db.prepare('INSERT INTO dar_fts (rowid, code, description, chapter) VALUES (?,?,?,?)');
    const insLine = db.prepare('INSERT INTO dar_lines (item_id, seq, section, code, description, unit, qty, rate, amount) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const it of items) {
      const code = txt(it.code, 40), description = txt(it.description), chapter = txt(it.chapter, 200);
      const id = insItem.run(ed, code, chapter, description, txt(it.unit, 30), num(it.rate), num(it.basis_qty), txt(it.basis_unit, 30), txt(it.page, 20)).lastInsertRowid;
      insFts.run(id, code, description, chapter || '');
      (it.lines || []).forEach((l, i) => insLine.run(id, i + 1, txt(l.section, 60), txt(l.code, 40), txt(l.description, 1000), txt(l.unit, 30), num(l.qty), num(l.rate), num(l.amount)));
    }
    return { edition, items: items.length };
  })();
}

// On start-up, load any data/dar/*.json edition that is not in the database yet.
function autoImport(db, dir = path.join(__dirname, '..', 'data', 'dar')) {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (db.prepare('SELECT 1 FROM dar_editions WHERE name = ?').get(String(data.edition || '').trim())) continue;
      const r = importDar(db, data);
      console.log(`DAR loaded: ${r.edition} (${r.items} items) from ${f}`);
    } catch (e) { console.error(`DAR file ${f} not loaded: ${e.message}`); }
  }
}

module.exports = { importDar, autoImport };
