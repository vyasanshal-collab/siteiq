// DAR (CPWD Delhi Analysis of Rates): search items and read each item's analysis.
// Engineers and admins only. Storekeepers and suppliers are refused (and never see rates).
const { bad, notFound, intId } = require('../util');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = (r, ctx) => {
  const { db, auth } = ctx;
  const can = auth.requireRole('admin', 'pm', 'engineer');

  const editionId = q => {
    if (q.edition) { const e = db.prepare('SELECT id FROM dar_editions WHERE id = ?').get(intId(q.edition, 'edition')); if (!e) throw notFound('Edition not found.'); return e.id; }
    const e = db.prepare('SELECT id FROM dar_editions ORDER BY imported_at DESC, id DESC LIMIT 1').get();
    return e ? e.id : null;
  };

  r.get('/dar/meta', can, wrap((req, res) => {
    const editions = db.prepare('SELECT id, name, source, item_count, imported_at FROM dar_editions ORDER BY imported_at DESC, id DESC').all();
    const ed = editions.length ? editionId(req.query) : null;
    const chapters = ed ? db.prepare(`SELECT chapter, count(*) AS n, min(id) AS first FROM dar_items WHERE edition_id = ? AND chapter IS NOT NULL GROUP BY chapter ORDER BY first`).all(ed).map(c => ({ chapter: c.chapter, n: c.n })) : [];
    res.json({ editions, edition_id: ed, chapters });
  }));

  r.get('/dar/search', can, wrap((req, res) => {
    const ed = editionId(req.query);
    if (!ed) return res.json({ items: [], total: 0 });
    const q = String(req.query.q || '').trim().slice(0, 120);
    const chapter = String(req.query.chapter || '').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 40, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const where = ['i.edition_id = ?'], args = [ed];
    if (chapter) { where.push('i.chapter = ?'); args.push(chapter); }
    let from = 'dar_items i', order = 'i.id';
    if (q) {
      if (/^\d+(\.\d+)*\.?$/.test(q)) { where.push('(i.code = ? OR i.code LIKE ?)'); args.push(q.replace(/\.$/, ''), q.replace(/\.$/, '') + '.%'); }
      else {
        // Every word must match (prefix match), e.g. "brick 1:6" or "excav hard rock".
        const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
        if (!words.length) return res.json({ items: [], total: 0 });
        from = 'dar_fts f JOIN dar_items i ON i.id = f.rowid';
        where.push('dar_fts MATCH ?'); args.push(words.slice(0, 8).map(w => `"${w}"*`).join(' AND '));
        order = 'f.rank';
      }
    }
    const w = where.join(' AND ');
    const total = db.prepare(`SELECT count(*) AS n FROM ${from} WHERE ${w}`).get(...args).n;
    const items = db.prepare(`SELECT i.id, i.code, i.chapter, i.description, i.unit, i.rate FROM ${from} WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    res.json({ items, total, offset, limit });
  }));

  r.get('/dar/items/:id', can, wrap((req, res) => {
    const item = db.prepare(`SELECT i.*, e.name AS edition FROM dar_items i JOIN dar_editions e ON e.id = i.edition_id WHERE i.id = ?`).get(intId(req.params.id, 'id'));
    if (!item) throw notFound('Item not found.');
    const lines = db.prepare('SELECT section, code, description, unit, qty, rate, amount FROM dar_lines WHERE item_id = ? ORDER BY seq').all(item.id);
    res.json({ item, lines });
  }));

  // Admin: load or replace an edition from a JSON file (same format as data/dar/*.json).
  r.post('/dar/import', auth.requireRole('admin'), wrap((req, res) => {
    let result;
    try { result = require('../dar').importDar(db, req.body); } catch (e) { throw bad(e.message); }
    ctx.audit(req.user.id, 'import', 'dar', null, result);
    res.json(result);
  }));
};
