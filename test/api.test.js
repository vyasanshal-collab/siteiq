// Automated checks for access rules, calculations and face check-in.
// Run: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load } = require('../server/config');
const { open } = require('../server/db');
const { createApp, findMoney } = require('../server/app');
const { createFaceProvider } = require('../server/face');
const { createAdmin, demo } = require('../server/setup');
const { istDay } = require('../server/util');

let server, base, db, tmp;
const FACE_A = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 1)]).toString('base64');
const FACE_B = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 2)]).toString('base64');

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'siteiq-test-'));
  const cfg = load({ NODE_ENV: 'test', DB_PATH: path.join(tmp, 'db.sqlite'), UPLOAD_DIR: path.join(tmp, 'up'), FACE_PROVIDER: 'mock', MOCK_FACE_MODE: 'exact' });
  db = open(cfg.dbPath);
  createAdmin(db, 'Admin', '9876543210', '123456');
  demo(db);
  const { app } = createApp(cfg, { db, face: createFaceProvider(cfg.face) });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function session(mobile, pin = '111111') {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile, pin }) });
  assert.equal(r.status, 200, 'login ' + mobile);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch (_) {}
    return { status: res.status, data };
  };
  return { get: u => call('GET', u), post: (u, b) => call('POST', u, b || {}), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b) };
}

test('wrong PIN five times locks the login', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: '9000000003', pin: '000000' }) });
    assert.equal(r.status, 401);
  }
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: '9000000003', pin: '111111' }) });
  assert.equal(r.status, 429);
  db.prepare(`UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE mobile = '9000000003'`).run();
});

test('writes must be JSON (blocks cross-site form posts)', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'mobile=9876543210&pin=123456' });
  assert.equal(r.status, 415);
});

test('storekeeper never receives money and is refused finance, labour and setup', async () => {
  const s = await session('9000000002');
  for (const u of ['/api/sites/1/stock', '/api/sites/1/material-forms', '/api/sites/1/entries', '/api/sites/1/dashboard']) {
    const r = await s.get(u);
    assert.equal(r.status, 200, u);
    assert.equal(findMoney(r.data), null, 'money field in ' + u);
    assert.ok(!JSON.stringify(r.data).includes('₹'), 'rupee sign in ' + u);
  }
  for (const u of ['/api/sites/1/bills', '/api/sites/1/recon', '/api/sites/1/expenses', '/api/sites/1/labour', '/api/admin/pos', '/api/admin-users']) {
    assert.equal((await s.get(u)).status, 403, u);
  }
});

test('storekeeper sees only own entries and edits only own entries made today', async () => {
  const s = await session('9000000002');
  const eng = await session('9000000003');
  const mine = await s.post('/api/sites/1/grn', { item_id: 1, qty: 10, po_id: 1, vehicle: 'UP16 AA 1111', client_id: 'k-own' });
  assert.equal(mine.status, 200);
  const engs = await eng.post('/api/sites/1/grn', { item_id: 3, qty: 2, client_id: 'k-eng' });
  assert.equal(engs.status, 200);
  const list = (await s.get('/api/sites/1/entries')).data.entries;
  assert.ok(list.every(e => e.by_name === 'Demo Storekeeper'), 'only own entries');
  assert.equal((await s.patch(`/api/entries/grn/${engs.data.id}`, { qty: 3, reason: 'Counting error' })).status, 403, 'cannot edit others');
  const old = db.prepare(`SELECT id FROM grn WHERE created_by = (SELECT id FROM users WHERE mobile='9000000002') AND day < ? LIMIT 1`).get(istDay());
  assert.equal((await s.patch(`/api/entries/grn/${old.id}`, { qty: 1, reason: 'Counting error' })).status, 403, 'cannot edit old');
  assert.equal((await s.patch(`/api/entries/grn/${mine.data.id}`, { qty: 9, reason: 'Counting error' })).status, 200, 'can edit own today');
  const ed = db.prepare(`SELECT * FROM entry_edits WHERE entry_type='grn' AND entry_id = ?`).get(mine.data.id);
  assert.equal(ed.from_qty, 10); assert.equal(ed.to_qty, 9);
});

test('offline resend with the same client_id creates one entry', async () => {
  const s = await session('9000000002');
  const a = await s.post('/api/sites/1/issues', { item_id: 2, qty: 0.1, activity_id: 2, client_id: 'dup-1' });
  const b = await s.post('/api/sites/1/issues', { item_id: 2, qty: 0.1, activity_id: 2, client_id: 'dup-1' });
  assert.equal(a.data.id, b.data.id); assert.equal(b.data.duplicate, true);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM issues WHERE client_id = 'dup-1'`).get().n, 1);
});

test('cannot issue more than stock', async () => {
  const s = await session('9000000002');
  const r = await s.post('/api/sites/1/issues', { item_id: 4, qty: 99999, activity_id: 1 });
  assert.equal(r.status, 400); assert.equal(r.data.code, 'insufficient_stock');
});

test('reconciliation flags cement used over the norm', async () => {
  const eng = await session('9000000003');
  const r = await eng.get('/api/sites/1/recon');
  const cem = r.data.activities[0].rows.find(x => x.item.startsWith('Cement'));
  assert.equal(cem.should_use, 336); assert.equal(cem.used, 352); assert.equal(cem.variance_pct, 4.8); assert.equal(cem.status, 'over');
});

test('bill pays only what was received and never pays the same delivery twice', async () => {
  const admin = await session('9876543210', '123456');
  const recv = db.prepare('SELECT SUM(qty) q FROM grn WHERE po_id = 1 AND item_id = 1').get().q; // includes test receipts
  const b1 = (await admin.get('/api/bills/1')).data;
  assert.equal(b1.lines[0].received, recv);
  assert.equal(b1.payable, Math.min(800, recv) * 385);
  assert.equal((await admin.post('/api/bills/1/decision', { decision: 'approve' })).status, 200);
  const nb = await admin.post('/api/sites/1/bills', { po_id: 1, invoice_no: 'SGT/2299', lines: [{ item_id: 1, qty: 100, rate: 385 }] });
  assert.equal(nb.status, 200);
  const b2 = (await admin.get(`/api/bills/${nb.data.id}`)).data;
  assert.equal(b2.lines[0].billed_before, Math.min(800, recv));
  assert.equal(b2.payable, Math.max(0, Math.min(recv, 800) - Math.min(800, recv)) * 385);
  assert.equal(b2.matched, false);
  // Duplicate invoice numbers are refused.
  assert.equal((await admin.post('/api/sites/1/bills', { po_id: 1, invoice_no: 'SGT/2299', lines: [{ item_id: 1, qty: 1, rate: 385 }] })).status, 400);
});

test('rate higher than PO is flagged and paid at PO rate', async () => {
  const admin = await session('9876543210', '123456');
  const b = (await admin.get('/api/bills/2')).data;
  const sand = b.lines.find(l => l.item.startsWith('River'));
  assert.equal(sand.payable, 30 * 1850);
  assert.ok(sand.issues.some(t => t.includes('Rate')));
});

test('face attendance: enrol, wrong face rejected, right face verified, no double check-in', async () => {
  const eng = await session('9000000003');
  const sup = await session('9000000004');
  const lab = (await sup.get('/api/sites/1/labour')).data;
  assert.equal(lab.gangs.length, 1, 'supplier sees only own gang');
  assert.equal(findMoney(lab), null);
  const w = lab.gangs[0].workers[0];
  const other = (await eng.get('/api/sites/1/labour')).data.gangs.find(g => g.vendor !== lab.gangs[0].vendor).workers[0];

  // Not enrolled yet.
  assert.equal((await sup.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_A })).data.code, 'not_enrolled');
  // Supplier cannot enrol; engineer enrols with consent.
  assert.equal((await sup.post(`/api/workers/${w.id}/enrol`, { photo: FACE_A, id_checked: 'Aadhaar xxxx 1234', consent: true })).status, 403);
  assert.equal((await eng.post(`/api/workers/${w.id}/enrol`, { photo: FACE_A, id_checked: 'Aadhaar xxxx 1234' })).status, 400, 'consent required');
  assert.equal((await eng.post(`/api/workers/${w.id}/enrol`, { photo: FACE_A, id_checked: '123456789012', consent: true })).status, 400, 'full ID refused');
  assert.equal((await eng.post(`/api/workers/${w.id}/enrol`, { photo: FACE_A, id_checked: 'Aadhaar xxxx 1234', consent: true })).status, 200);

  // Supplier cannot check in another supplier's worker.
  await eng.post(`/api/workers/${other.id}/enrol`, { photo: FACE_B, id_checked: 'Voter xxxx 9', consent: true });
  assert.equal((await sup.post('/api/sites/1/checkin', { worker_id: other.id, photo: FACE_B })).status, 403);

  // Wrong face.
  const bad = await sup.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_B, client_id: 'ci-1' });
  assert.equal(bad.status, 422); assert.equal(bad.data.status, 'rejected');
  // Right face.
  const ok = await sup.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_A, client_id: 'ci-2' });
  assert.equal(ok.status, 200); assert.equal(ok.data.status, 'verified');
  // Counted once, flagged for review because it came from the supplier's phone.
  const after = (await eng.get('/api/sites/1/labour')).data.gangs.flatMap(g => g.workers).find(x => x.id === w.id);
  assert.equal(after.present, true);
  assert.equal(after.attempts.find(a => a.status === 'verified').review, 'to_review');
  // No second check-in the same day.
  assert.equal((await sup.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_A })).status, 409);
  // There is no endpoint that sets attendance without a face.
  assert.equal((await eng.post('/api/sites/1/attendance', { worker_id: w.id })).status, 404);
});

test('check-in outside the site boundary is rejected', async () => {
  db.prepare('UPDATE sites SET lat = 28.6000, lng = 77.4000, radius_m = 200 WHERE id = 1').run();
  const eng = await session('9000000003');
  const lab = (await eng.get('/api/sites/1/labour')).data;
  const w = lab.gangs.flatMap(g => g.workers).find(x => x.enrolled && !x.present);
  const far = await eng.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_B, lat: 28.62, lng: 77.40, accuracy: 10 });
  assert.equal(far.status, 422); assert.equal(far.data.reason, 'outside_site');
  const near = await eng.post('/api/sites/1/checkin', { worker_id: w.id, photo: FACE_B, lat: 28.6005, lng: 77.4002, accuracy: 10 });
  assert.equal(near.status, 200, JSON.stringify(near.data));
  db.prepare('UPDATE sites SET lat = NULL, lng = NULL WHERE id = 1').run();
});

test('photos are served only to people allowed to see them', async () => {
  const sup = await session('9000000004');
  const store = await session('9000000002');
  const enrolPhoto = db.prepare(`SELECT id FROM photos WHERE kind = 'enrol' LIMIT 1`).get().id;
  assert.equal((await sup.get('/api/photos/' + enrolPhoto)).status, 404);
  assert.equal((await store.get('/api/photos/' + enrolPhoto)).status, 404);
});

test('expenses above the limit wait for admin approval; engineer cannot approve', async () => {
  const eng = await session('9000000003');
  const admin = await session('9876543210', '123456');
  const small = await eng.post('/api/sites/1/expenses', { category: 'Fuel', description: 'Petrol', amount: 500 });
  assert.equal(small.data.status, 'approved');
  const big = await eng.post('/api/sites/1/expenses', { category: 'Repairs', description: 'Mixer repair', amount: 6500 });
  assert.equal(big.data.status, 'pending');
  assert.equal((await eng.post(`/api/expenses/${big.data.id}/decision`, { decision: 'approved' })).status, 403);
  assert.equal((await admin.post(`/api/expenses/${big.data.id}/decision`, { decision: 'approved' })).status, 200);
});

test('a deactivated worker loses their face data', async () => {
  const admin = await session('9876543210', '123456');
  const w = db.prepare('SELECT id FROM workers WHERE face_id IS NOT NULL LIMIT 1').get();
  assert.equal((await admin.put(`/api/admin/workers/${w.id}`, { active: false })).status, 200);
  const row = db.prepare('SELECT face_id, enrol_photo_id, consent_at FROM workers WHERE id = ?').get(w.id);
  assert.equal(row.face_id, null); assert.equal(row.enrol_photo_id, null); assert.equal(row.consent_at, null);
});

test('money guard detects money fields', () => {
  assert.equal(findMoney({ a: [{ b: { rate: 1 } }] }), '.a[0].b.rate');
  assert.equal(findMoney({ items: [{ stock: 1 }] }), null);
});

// Made-up test data only (not real DAR figures).
const DAR_TEST = { edition: 'TEST DAR', items: [
  { code: '9.1', chapter: '9 TEST WORK', description: 'Test brick work in cement mortar 1:6', unit: 'cum', rate: 100.5, basis_qty: 1, basis_unit: 'cum',
    lines: [{ section: 'Material', description: 'Test bricks', unit: 'nos', qty: 2, rate: 10, amount: 20 }, { description: 'Total', amount: 100.5 }] },
  { code: '9.2', chapter: '9 TEST WORK', description: 'Test excavation in hard rock', unit: 'cum', rate: 50 },
  { code: '9.2', description: 'duplicate code is skipped' },
] };

test('DAR rates: engineers and admins search and read analysis; storekeeper and supplier refused', async () => {
  const a = await session('9876543210', '123456');
  assert.equal((await (await session('9000000003')).post('/api/dar/import', DAR_TEST)).status, 403, 'engineer cannot import');
  const imp = await a.post('/api/dar/import', DAR_TEST);
  assert.equal(imp.status, 200); assert.equal(imp.data.items, 2);
  const again = await a.post('/api/dar/import', DAR_TEST);
  assert.equal(again.data.items, 2, 're-import replaces the edition');
  const e = await session('9000000003');
  const meta = await e.get('/api/dar/meta');
  assert.equal(meta.data.editions.length, 1); assert.equal(meta.data.chapters[0].n, 2);
  const words = await e.get('/api/dar/search?q=' + encodeURIComponent('brick 1:6'));
  assert.equal(words.data.total, 1); assert.equal(words.data.items[0].code, '9.1');
  const prefix = await e.get('/api/dar/search?q=excav');
  assert.equal(prefix.data.items[0].code, '9.2');
  const code = await e.get('/api/dar/search?q=9.1');
  assert.equal(code.data.total, 1);
  const all = await e.get('/api/dar/search?q=9');
  assert.equal(all.data.total, 2, 'code prefix 9 finds 9.x');
  const item = await e.get(`/api/dar/items/${words.data.items[0].id}`);
  assert.equal(item.data.lines.length, 2); assert.equal(item.data.item.rate, 100.5);
  for (const m of ['9000000002', '9000000004']) {
    const s = await session(m);
    assert.equal((await s.get('/api/dar/search?q=brick')).status, 403);
    assert.equal((await s.get('/api/dar/meta')).status, 403);
  }
});

// ---------- Planning ----------
const P = require('../server/plan');

test('plan maths: working days, periods and straight-line baseline', () => {
  assert.equal(P.monIdx(P.toN('2026-12-07')), 0, '7 Dec 2026 is a Monday');
  assert.equal(P.workDays('2026-12-01', '2026-12-31', '1111110'), 27);
  assert.equal(P.workDays('2026-12-01', '2026-12-31', '1111111'), 31);
  assert.equal(P.workDays('2026-12-10', '2026-12-01'), 0);
  let n = 0; for (let d = '2026-01-01'; d <= '2026-12-31'; d = P.addDays(d, 1)) if (P.isWorkDay(d, '1111100')) n++;
  assert.equal(P.workDays('2026-01-01', '2026-12-31', '1111100'), n, 'fast count = day-by-day count');
  assert.deepEqual(P.periodRange('week', '2026-12-13'), { from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(P.periodRange('month', '2028-02-10'), { from: '2028-02-01', to: '2028-02-29' }, 'leap year');
  const a = { planned_qty: 270, start_day: '2026-12-01', finish_day: '2026-12-31' };
  assert.equal(P.baselineCum(a, '2026-11-30', '1111110'), 0);
  assert.equal(P.baselineCum(a, '2026-12-05', '1111110'), 50);
  assert.equal(P.baselineCum(a, '2026-12-06', '1111110'), 50, 'Sunday adds nothing');
  assert.equal(P.baselineCum(a, '2027-01-05', '1111110'), 270);
});

test('plan: storekeeper and labour supplier cannot open or enter planning', async () => {
  const site = db.prepare(`SELECT id FROM sites WHERE name LIKE 'DEMO%'`).get().id;
  for (const m of ['9000000002', '9000000004']) {
    const s = await session(m);
    assert.equal((await s.get(`/api/sites/${site}/plan`)).status, 403);
    assert.equal((await s.get(`/api/sites/${site}/plan/entry`)).status, 403);
    assert.equal((await s.post(`/api/sites/${site}/plan/progress`, { activity_id: 1, day: istDay(), qty: 1 })).status, 403);
  }
});

test('plan: import, daily progress with manpower, targets, report and CSV', async () => {
  const site = db.prepare(`SELECT id FROM sites WHERE name LIKE 'DEMO%'`).get().id;
  const a = await session('9876543210', '123456'), e = await session('9000000003');
  const today = istDay(), wk = P.periodRange('week', today);
  // Import: engineers cannot; bad rows are listed and nothing is saved.
  const rows = [{ group: 'Test block', activity: 'Test PCC', unit: 'cum', planned_qty: '60', start: P.addDays(today, -6), finish: P.addDays(today, 30), rate: '5000' }];
  assert.equal((await e.post(`/api/sites/${site}/plan/import`, { rows })).status, 403);
  const badImp = await a.post(`/api/sites/${site}/plan/import`, { rows: [...rows, { activity: 'No unit' }, { activity: 'Bad date', unit: 'sqm', start: '31/12/2026' }] });
  assert.equal(badImp.status, 400); assert.equal(badImp.data.rows.length, 2);
  assert.ok(!db.prepare(`SELECT 1 FROM activities WHERE name = 'Test PCC'`).get(), 'nothing saved when a row is wrong');
  const imp = await a.post(`/api/sites/${site}/plan/import`, { rows });
  assert.deepEqual(imp.data, { added: 1, updated: 0 });
  const again = await a.post(`/api/sites/${site}/plan/import`, { rows: [{ ...rows[0], planned_qty: '64' }] });
  assert.deepEqual(again.data, { added: 0, updated: 1 }, 'same group + name updates');
  const act = db.prepare(`SELECT * FROM activities WHERE name = 'Test PCC'`).get();
  assert.equal(act.planned_qty, 64);

  // Daily entry: gang + own staff; saving again replaces, never adds twice.
  const gang = db.prepare('SELECT id, trade FROM gangs WHERE site_id = ? LIMIT 1').get(site);
  const entry = { activity_id: act.id, day: today, qty: 5, remarks: 'Grid A–C', deployment: [{ gang_id: gang.id, workers: 4 }, { trade: 'Masons (own)', workers: 2.5 }] };
  assert.equal((await e.post(`/api/sites/${site}/plan/progress`, entry)).data.done, 5);
  assert.equal((await e.post(`/api/sites/${site}/plan/progress`, { ...entry, qty: 6 })).data.done, 6);
  assert.equal(db.prepare('SELECT SUM(workers) AS w FROM deployment WHERE activity_id = ?').get(act.id).w, 6.5);
  const y = P.addDays(today, -1);
  await e.post(`/api/sites/${site}/plan/progress`, { activity_id: act.id, day: y, qty: 4, deployment: [{ trade: 'Masons (own)', workers: 2 }] });
  // Day windows: no future days; engineers only the last 3 days; admins any past day.
  assert.equal((await e.post(`/api/sites/${site}/plan/progress`, { ...entry, day: P.addDays(today, 1) })).status, 400);
  assert.equal((await e.post(`/api/sites/${site}/plan/progress`, { ...entry, day: P.addDays(today, -5) })).status, 403);
  assert.equal((await a.post(`/api/sites/${site}/plan/progress`, { activity_id: act.id, day: P.addDays(today, -5), qty: 3 })).status, 200);
  assert.equal(db.prepare('SELECT done_qty FROM activities WHERE id = ?').get(act.id).done_qty, 13);
  // Clearing an entry (0, no manpower, no remarks) removes it.
  await a.post(`/api/sites/${site}/plan/progress`, { activity_id: act.id, day: P.addDays(today, -5), qty: 0 });
  assert.equal(db.prepare('SELECT done_qty FROM activities WHERE id = ?').get(act.id).done_qty, 10);

  // Week report: achieved = entries inside the week; man-days and value follow.
  const rep = await e.get(`/api/sites/${site}/plan?period=week&date=${today}`);
  const row = rep.data.activities.find(x => x.id === act.id);
  const inWeek = [today, y].filter(d => d >= wk.from).length === 2 ? 10 : 6;
  assert.equal(row.achieved, inWeek);
  assert.equal(row.target_source, 'plan');
  assert.equal(row.value, inWeek * 5000);
  // Week target set by the team wins; the day target is the week target over its working days.
  assert.equal((await e.put(`/api/sites/${site}/plan/targets`, { activity_id: act.id, period: 'week', start_day: today, qty: 36 })).status, 200);
  const rep2 = await e.get(`/api/sites/${site}/plan?period=week&date=${today}`);
  assert.equal(rep2.data.activities.find(x => x.id === act.id).target, 36);
  const ent = await e.get(`/api/sites/${site}/plan/entry?day=${today}`);
  const er = ent.data.activities.find(x => x.id === act.id);
  if (P.isWorkDay(today, '1111110')) assert.equal(er.target, 6); else assert.equal(er.target, 0);
  assert.equal(er.progress.qty, 6); assert.equal(er.deployment.length, 2);
  await e.put(`/api/sites/${site}/plan/targets`, { activity_id: act.id, period: 'week', start_day: today, qty: null });
  assert.equal((await e.get(`/api/sites/${site}/plan?period=week&date=${today}`)).data.activities.find(x => x.id === act.id).target_source, 'plan');
  // Activity detail: series, manpower by trade, entries.
  const det = await e.get(`/api/sites/${site}/plan/activities/${act.id}?period=month&date=${today}`);
  assert.ok(det.data.series.length > 2);
  assert.ok(det.data.activity.manpower.some(m => m.trade === 'Masons (own)'));
  assert.equal(det.data.entries[0].day, today);
  // CSV
  const csv = await fetch(`${base}/api/sites/${site}/plan/report.csv?period=week`, { headers: { cookie: (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: '9000000003', pin: '111111' }) })).headers.get('set-cookie').split(';')[0] } });
  const text = await csv.text();
  assert.equal(csv.status, 200); assert.ok(text.includes('Test PCC') && text.includes('Manpower by trade'));
  // The measurement-book correction keeps daily entries and adjusts only the earlier work.
  assert.equal((await e.patch(`/api/activities/${act.id}/done`, { done_qty: 5 })).status, 400);
  assert.equal((await e.patch(`/api/activities/${act.id}/done`, { done_qty: 15 })).status, 200);
  assert.equal(db.prepare('SELECT opening_qty FROM activities WHERE id = ?').get(act.id).opening_qty, 5);
  // Admin set-up refuses a finish before the start.
  assert.equal((await a.put(`/api/admin/activities/${act.id}`, { finish_day: P.addDays(today, -30) })).status, 400);
});

// ---------- Project manager and client roles ----------
test('client sees only progress, without money, material, vendors, remarks or names', async () => {
  const site = db.prepare(`SELECT id FROM sites WHERE name LIKE 'DEMO%'`).get().id;
  const c = await session('9000000006');
  const rep = await c.get(`/api/sites/${site}/plan?period=month`);
  assert.equal(rep.status, 200);
  assert.ok(rep.data.activities.length > 0);
  assert.equal(findMoney(rep.data), null, 'no money fields');
  assert.ok(rep.data.activities.every(x => !('materials' in x) && !('rate' in x) && !('value' in x)));
  const brick = rep.data.activities.find(x => x.name.startsWith('Brick work'));
  const det = await c.get(`/api/sites/${site}/plan/activities/${brick.id}?period=month`);
  assert.equal(det.status, 200);
  assert.equal(det.data.targets, undefined);
  assert.equal(det.data.activity.materials, undefined);
  assert.ok(det.data.activity.manpower.every(m => !('vendor' in m) && !('gang_id' in m)));
  assert.ok(det.data.entries.every(e => !('remarks' in e) && !('by_name' in e)));
  const text = JSON.stringify(det.data) + JSON.stringify(rep.data);
  assert.ok(!text.includes('Bricks not delivered') && !text.includes('Demo Site Engineer') && !text.includes('Sharma Construction'));
  // Nothing else is open to a client.
  for (const u of [`/api/sites/${site}/dashboard`, `/api/sites/${site}/stock`, `/api/sites/${site}/labour`, `/api/sites/${site}/expenses`, `/api/sites/${site}/bills`, '/api/dar/meta', `/api/sites/${site}/plan/entry`, `/api/sites/${site}/plan/activities`, '/api/plan/portfolio', '/api/admin/sites'])
    assert.equal((await c.get(u)).status, 403, u);
  assert.equal((await c.post(`/api/sites/${site}/plan/progress`, { activity_id: brick.id, day: istDay(), qty: 1 })).status, 403);
  assert.equal((await c.put(`/api/sites/${site}/plan/targets`, { activity_id: brick.id, period: 'week', start_day: istDay(), qty: 1 })).status, 403);
  const photo = db.prepare('SELECT id FROM photos LIMIT 1').get();
  if (photo) assert.equal((await c.get(`/api/photos/${photo.id}`)).status, 404);
  // Client CSV: no remarks column, no material section.
  const ck = (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: '9000000006', pin: '111111' }) })).headers.get('set-cookie').split(';')[0];
  const csv = await (await fetch(`${base}/api/sites/${site}/plan/report.csv?period=month`, { headers: { cookie: ck } })).text();
  assert.ok(!csv.includes('Last remarks') && !csv.includes('Material issued') && !csv.includes('Bricks not delivered'));
});

test('project manager: edits the plan and corrects old progress on own sites only; no admin powers', async () => {
  const site = db.prepare(`SELECT id FROM sites WHERE name LIKE 'DEMO%'`).get().id;
  const other = db.prepare(`INSERT INTO sites (name) VALUES ('Other site – not assigned')`).run().lastInsertRowid;
  const pm = await session('9000000005'), e = await session('9000000003');
  const today = istDay();
  const add = await pm.post(`/api/sites/${site}/plan/activities`, { grp: 'PM block', name: 'PM test activity', unit: 'sqm', planned_qty: 100, start_day: P.addDays(today, -20), finish_day: P.addDays(today, 10) });
  assert.equal(add.status, 200);
  assert.equal((await pm.post(`/api/sites/${site}/plan/activities`, { grp: 'PM block', name: 'PM test activity', unit: 'sqm' })).status, 400, 'duplicate name in group');
  assert.equal((await pm.put(`/api/sites/${site}/plan/activities/${add.data.id}`, { finish_day: P.addDays(today, -30) })).status, 400, 'finish before start');
  assert.equal((await pm.put(`/api/sites/${site}/plan/activities/${add.data.id}`, { planned_qty: 120 })).status, 200);
  assert.equal((await e.post(`/api/sites/${site}/plan/activities`, { name: 'Engineer cannot', unit: 'cum' })).status, 403);
  assert.equal((await pm.post(`/api/sites/${other}/plan/activities`, { name: 'Wrong site', unit: 'cum' })).status, 404);
  assert.equal((await pm.post(`/api/sites/${site}/plan/import`, { rows: [{ group: 'PM block', activity: 'PM imported', unit: 'cum', planned_qty: 5 }] })).status, 200);
  // Corrections older than 3 days: project manager yes, engineer no.
  assert.equal((await pm.post(`/api/sites/${site}/plan/progress`, { activity_id: add.data.id, day: P.addDays(today, -10), qty: 7 })).status, 200);
  assert.equal((await e.post(`/api/sites/${site}/plan/progress`, { activity_id: add.data.id, day: P.addDays(today, -10), qty: 8 })).status, 403);
  // Portfolio: own sites only, with today's entry status.
  const pf = await pm.get('/api/plan/portfolio');
  assert.equal(pf.status, 200);
  assert.deepEqual(pf.data.sites.map(s => s.id), [site]);
  assert.ok(pf.data.sites[0].engineers.includes('Demo Site Engineer'));
  // Works like an engineer elsewhere; no admin set-up, logins or bill decisions.
  assert.equal((await pm.get(`/api/sites/${site}/dashboard`)).status, 200);
  assert.equal((await pm.get('/api/admin/sites')).status, 403);
  assert.equal((await pm.post('/api/admin-users', { name: 'X', mobile: '9111111111', role: 'admin', pin: '123456' })).status, 403);
  const bill = db.prepare('SELECT id FROM bills LIMIT 1').get();
  assert.equal((await pm.post(`/api/bills/${bill.id}/decision`, { decision: 'approve' })).status, 403);
  // Admin can create both new roles.
  const a = await session('9876543210', '123456');
  assert.equal((await a.post('/api/admin-users', { name: 'Client Two', mobile: '9222222222', role: 'client', pin: '246810', site_ids: [site] })).status, 200);
  assert.equal((await a.post('/api/admin-users', { name: 'PM Two', mobile: '9333333333', role: 'pm', pin: '246810', site_ids: [] })).status, 400, 'needs a site');
});
