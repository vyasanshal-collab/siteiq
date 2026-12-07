const { istDay, bad, forbidden, notFound, posNum, str, intId, round, haversine, HttpError } = require('../util');
const { savePhoto, deletePhoto } = require('../photos');
const { FaceError } = require('../face');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const REJECT_TEXT = {
  no_face: 'No clear face in the photo. Retake it facing the camera in good light.',
  no_match: 'Face does not match this worker. Attendance not marked.',
  other_worker: 'This face belongs to a different registered worker. Attendance not marked; the site engineer is alerted.',
  outside_site: 'You are outside the site boundary. Check in at the site.',
  no_location: 'Location is needed for check-in. Turn on location and try again.',
};

module.exports = (r, ctx) => {
  const { db, cfg, face, auth, audit } = ctx;
  const managers = auth.requireRole('admin', 'pm', 'engineer');
  const labourUsers = auth.requireRole('admin', 'pm', 'engineer', 'supplier');

  function gangsFor(req, siteId) {
    const base = `SELECT g.*, v.name AS vendor, a.name AS activity FROM gangs g JOIN vendors v ON v.id = g.vendor_id LEFT JOIN activities a ON a.id = g.activity_id WHERE g.site_id = ? AND g.active = 1`;
    if (req.user.role === 'supplier') return db.prepare(base + ' AND g.vendor_id = ? ORDER BY g.id').all(siteId, req.user.vendor_id || -1);
    return db.prepare(base + ' ORDER BY g.id').all(siteId);
  }

  // Labour today. Suppliers see only their own gangs and workers.
  r.get('/sites/:siteId/labour', labourUsers, wrap((req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : istDay();
    const workers = db.prepare('SELECT id, name, code, face_id IS NOT NULL AS enrolled FROM workers WHERE gang_id = ? AND active = 1 ORDER BY name');
    const att = db.prepare(`SELECT a.id, a.worker_id, a.time_in, a.device, a.status, a.reject_reason, a.review, a.similarity, a.late_sync, a.photo_id, u.name AS by_name
        FROM attendance a JOIN users u ON u.id = a.created_by WHERE a.site_id = ? AND a.day = ? ORDER BY a.id`).all(s, day);
    const out = db.prepare('SELECT qty FROM outputs WHERE gang_id = ? AND day = ?');
    const isMgr = req.user.role !== 'supplier';
    const gangs = gangsFor(req, s).map(g => {
      const ws = workers.all(g.id).map(w => {
        const mine = att.filter(a => a.worker_id === w.id);
        const ok = mine.find(a => a.status === 'verified' && a.review !== 'rejected');
        const row = { id: w.id, name: w.name, code: w.code, enrolled: !!w.enrolled,
          present: !!ok, time_in: ok ? ok.time_in : null, device: ok ? ok.device : null };
        if (isMgr) {
          row.attempts = mine.map(a => ({ id: a.id, time_in: a.time_in, device: a.device, status: a.status, reject_reason: a.reject_reason, review: a.review,
            similarity: a.similarity == null ? null : round(a.similarity, 1), late_sync: !!a.late_sync, photo_id: a.photo_id, by_name: a.by_name }));
        }
        return row;
      });
      const present = ws.filter(w => w.present).length;
      const g2 = { id: g.id, vendor: g.vendor, trade: g.trade, planned: g.planned, present, workers: ws };
      if (isMgr) {
        const o = out.get(g.id, day);
        Object.assign(g2, { activity: g.activity, activity_id: g.activity_id, norm: g.norm, norm_unit: g.norm_unit, output: o ? o.qty : null,
          productivity_pct: g.norm && present && o ? round(o.qty / present / g.norm * 100, 0) : null });
      }
      return g2;
    });
    const site = db.prepare('SELECT lat, lng, radius_m FROM sites WHERE id = ?').get(s);
    res.json({ day, geo_fence: site.lat != null && site.lng != null, gangs });
  }));

  function workerWithSite(req, workerId) {
    const w = db.prepare(`SELECT w.*, g.site_id, g.vendor_id FROM workers w JOIN gangs g ON g.id = w.gang_id WHERE w.id = ? AND w.active = 1`).get(workerId);
    if (!w) throw notFound('Worker not found.');
    auth.assertSite(req, w.site_id);
    return w;
  }

  // Enrol a worker's face. Site engineer or admin only, after an in-person ID check and consent.
  r.post('/workers/:id/enrol', managers, wrap(async (req, res) => {
    const w = workerWithSite(req, Number(req.params.id));
    if (req.body.consent !== true) throw bad('Record the worker\'s written consent for face attendance first.');
    const idChecked = str(req.body.id_checked, 'ID checked', { max: 40 });
    if (/\d{8,}/.test(idChecked.replace(/\s/g, ''))) throw bad('Do not store a full ID number. Enter the ID type and last 4 digits only.');
    const photo = savePhoto(db, cfg, { dataUrl: req.body.photo, kind: 'enrol', siteId: w.site_id, userId: req.user.id });
    let faceId;
    try { faceId = (await face.enrol({ workerId: w.id, image: photo.buffer })).faceId; }
    catch (e) { deletePhoto(db, cfg, photo.id); if (e instanceof FaceError) throw bad(e.message, e.code); throw e; }
    const oldFace = w.face_id, oldPhoto = w.enrol_photo_id;
    db.prepare(`UPDATE workers SET face_id = ?, enrol_photo_id = ?, id_checked = ?, consent_at = datetime('now'), enrolled_by = ?, enrolled_at = datetime('now') WHERE id = ?`)
      .run(faceId, photo.id, idChecked, req.user.id, w.id);
    if (oldFace && oldFace !== faceId) { try { await face.remove(oldFace); } catch (e) { console.error('face remove failed', e.message); } }
    if (oldPhoto) deletePhoto(db, cfg, oldPhoto);
    audit(req.user.id, 'face_enrol', 'worker', w.id, { reenrol: !!oldFace });
    res.json({ ok: true });
  }));

  // Remove face data (worker left, or consent withdrawn).
  r.post('/workers/:id/remove-face', managers, wrap(async (req, res) => {
    const w = workerWithSite(req, Number(req.params.id));
    if (w.face_id) await face.remove(w.face_id);
    db.prepare('UPDATE workers SET face_id = NULL, enrol_photo_id = NULL, consent_at = NULL WHERE id = ?').run(w.id);
    deletePhoto(db, cfg, w.enrol_photo_id);
    audit(req.user.id, 'face_remove', 'worker', w.id);
    res.json({ ok: true });
  }));

  // Face check-in. The only way attendance is recorded.
  r.post('/sites/:siteId/checkin', labourUsers, wrap(async (req, res) => {
    const s = auth.assertSite(req, req.params.siteId);
    const b = req.body;
    if (b.client_id) {
      const dup = db.prepare('SELECT id, status, reject_reason, time_in FROM attendance WHERE client_id = ?').get(String(b.client_id));
      if (dup) return res.json({ id: dup.id, status: dup.status, reason: dup.reject_reason, message: dup.reject_reason ? REJECT_TEXT[dup.reject_reason] : null, time_in: dup.time_in, duplicate: true });
    }
    const w = workerWithSite(req, intId(b.worker_id, 'Worker'));
    if (w.site_id !== s) throw bad('This worker is not on this site.');
    if (req.user.role === 'supplier' && w.vendor_id !== req.user.vendor_id) throw forbidden('You can check in only your own workers.');
    if (!w.face_id) throw bad('This worker\'s face is not enrolled. Ask the site engineer to enrol them.', 'not_enrolled');

    // Capture time: offline check-ins carry the time the photo was taken.
    const now = Date.now();
    let captured = b.captured_at ? Date.parse(b.captured_at) : now;
    if (!Number.isFinite(captured) || captured > now + 2 * 60000) captured = now;
    if (now - captured > 24 * 3600000) throw bad('This check-in is more than 24 hours old and cannot be accepted.', 'too_old');
    const capturedDate = new Date(captured);
    const day = istDay(capturedDate);
    const lateSync = now - captured > 30 * 60000 ? 1 : 0;

    const already = db.prepare(`SELECT time_in FROM attendance WHERE worker_id = ? AND day = ? AND status = 'verified' AND review <> 'rejected'`).get(w.id, day);
    if (already) throw new HttpError(409, `Already checked in today at ${new Date(already.time_in).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}.`, 'already_checked_in');

    const site = db.prepare('SELECT lat, lng, radius_m FROM sites WHERE id = ?').get(s);
    const lat = b.lat == null ? null : Number(b.lat), lng = b.lng == null ? null : Number(b.lng);
    const acc = b.accuracy == null ? null : Math.max(0, Number(b.accuracy) || 0);
    let distance = null, reason = null;
    if (site.lat != null && site.lng != null) {
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) reason = 'no_location';
      else {
        distance = round(haversine(site.lat, site.lng, lat, lng), 0);
        const allowance = Math.min(acc || 0, cfg.geo.maxAccuracyAllowance);
        if (distance > site.radius_m + allowance) reason = 'outside_site';
      }
    }

    const photo = savePhoto(db, cfg, { dataUrl: b.photo, kind: 'checkin', siteId: s, userId: req.user.id });
    let result = { match: false, similarity: null };
    if (!reason) {
      result = await face.verify({ workerId: w.id, faceId: w.face_id, image: photo.buffer });
      if (!result.match) reason = result.reason || 'no_match';
    }
    const status = reason ? 'rejected' : 'verified';
    const device = req.user.role === 'supplier' ? 'supplier' : (b.device === 'gate' ? 'gate' : 'engineer');
    const review = status === 'verified' && device === 'supplier' ? 'to_review' : 'none';
    const info = db.prepare(`INSERT INTO attendance (site_id, worker_id, day, time_in, device, photo_id, similarity, lat, lng, accuracy_m, distance_m, status, reject_reason, review, late_sync, created_by, client_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(s, w.id, day, capturedDate.toISOString(), device, photo.id, result.similarity == null ? null : result.similarity,
      Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null, acc, distance, status, reason, review, lateSync, req.user.id, b.client_id ? String(b.client_id) : null);
    audit(req.user.id, 'checkin', 'attendance', info.lastInsertRowid, { worker: w.id, status, reason, similarity: result.similarity, other: result.otherWorkerId || null });
    res.status(status === 'verified' ? 200 : 422).json({ id: info.lastInsertRowid, status, reason, message: reason ? REJECT_TEXT[reason] : null, time_in: capturedDate.toISOString(),
      similarity: result.similarity == null ? null : round(result.similarity, 1) });
  }));

  // Review a supplier-phone check-in.
  r.post('/attendance/:id/review', managers, wrap((req, res) => {
    const a = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(req.params.id));
    if (!a) throw notFound();
    auth.assertSite(req, a.site_id);
    if (!['ok', 'rejected'].includes(req.body.decision)) throw bad('Decision must be ok or rejected.');
    if (a.status !== 'verified') throw bad('Only verified check-ins can be reviewed.');
    db.prepare('UPDATE attendance SET review = ?, reviewed_by = ? WHERE id = ?').run(req.body.decision, req.user.id, a.id);
    audit(req.user.id, 'attendance_review', 'attendance', a.id, { decision: req.body.decision });
    res.json({ ok: true });
  }));

  // Daily output per gang.
  r.put('/gangs/:id/output', managers, wrap((req, res) => {
    const g = db.prepare('SELECT * FROM gangs WHERE id = ?').get(Number(req.params.id));
    if (!g) throw notFound();
    auth.assertSite(req, g.site_id);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(req.body.day || '') ? req.body.day : istDay();
    const qty = posNum(req.body.qty, 'Output', { max: 1e7, allowZero: true });
    db.prepare(`INSERT INTO outputs (gang_id, day, qty, updated_by) VALUES (?,?,?,?) ON CONFLICT(gang_id, day) DO UPDATE SET qty = excluded.qty, updated_by = excluded.updated_by`).run(g.id, day, qty, req.user.id);
    audit(req.user.id, 'output', 'gang', g.id, { day, qty });
    res.json({ ok: true });
  }));
};
