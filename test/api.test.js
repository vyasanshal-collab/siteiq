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
