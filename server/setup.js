// Setup commands:
//   node server/setup.js create-admin --name "Anshal" --mobile 9876543210 --pin 123456
//   node server/setup.js demo            (adds a sample site with sample data; for trying the app)
//   node server/setup.js import-dar data/dar/dar-2023.json   (loads or replaces a CPWD DAR edition)
const config = require('./config');
const { open } = require('./db');
const { hashPin, validMobile } = require('./auth');
const { istDay } = require('./util');

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };

function createAdmin(db, name = opt('name'), mobile = opt('mobile'), pin = opt('pin')) {
  if (!name || !validMobile(mobile) || !/^\d{6}$/.test(pin || '')) {
    console.error('Usage: node server/setup.js create-admin --name "Your Name" --mobile 9876543210 --pin 123456');
    process.exit(1);
  }
  const ex = db.prepare('SELECT id FROM users WHERE mobile = ?').get(mobile);
  if (ex) db.prepare(`UPDATE users SET name = ?, pin_hash = ?, role = 'admin', active = 1, failed_logins = 0, locked_until = NULL WHERE id = ?`).run(name, hashPin(pin), ex.id);
  else db.prepare(`INSERT INTO users (name, mobile, pin_hash, role) VALUES (?,?,?, 'admin')`).run(name, mobile, hashPin(pin));
  if (require.main === module) console.log(`Admin ready: ${name} (${mobile}). Log in with this mobile number and PIN.`);
}

function demo(db) {
  if (db.prepare(`SELECT 1 FROM sites WHERE name LIKE 'DEMO%'`).get()) { console.log('Demo data already exists.'); return; }
  const today = istDay(), dayAgo = n => istDay(new Date(Date.now() - n * 86400000));
  db.transaction(() => {
    const site = db.prepare(`INSERT INTO sites (name, address, lat, lng, radius_m) VALUES ('DEMO – Green Valley Tower B', 'Sample site', NULL, NULL, 250)`).run().lastInsertRowid;
    const v = (name, kind) => db.prepare('INSERT INTO vendors (name, kind) VALUES (?,?)').run(name, kind).lastInsertRowid;
    const sg = v('Shree Ganesh Traders', 'material'), bs = v('Bharat Steel Suppliers', 'material'), ys = v('Yamuna Sand Carriers', 'material');
    const vl = v('Verma Labour Supply', 'labour'), sc = v('Sharma Construction', 'labour');
    const it = (name, unit, open, min) => { const id = db.prepare('INSERT INTO items (name, unit) VALUES (?,?)').run(name, unit).lastInsertRowid; db.prepare('INSERT INTO site_items (site_id, item_id, opening_qty, min_qty) VALUES (?,?,?,?)').run(site, id, open, min); return id; };
    const cem = it('Cement OPC 53', 'bags', 120, 150), steel = it('TMT steel Fe500D', 'MT', 4.2, 3), sand = it('River sand', 'cum', 18, 15), agg = it('20 mm aggregate', 'cum', 22, 20);
    const po = (no, vendor, lines) => { const id = db.prepare('INSERT INTO pos (site_id, po_no, vendor_id, po_date) VALUES (?,?,?,?)').run(site, no, vendor, dayAgo(10)).lastInsertRowid; lines.forEach(l => db.prepare('INSERT INTO po_lines (po_id, item_id, qty, rate) VALUES (?,?,?,?)').run(id, ...l)); return id; };
    const p1 = po('PO-1184', sg, [[cem, 800, 385]]), p2 = po('PO-1179', bs, [[steel, 6, 58500]]), p3 = po('PO-1190', ys, [[sand, 30, 1850], [agg, 30, 1450]]);
    const act = (name, boq, unit, done, norms) => { const id = db.prepare('INSERT INTO activities (site_id, name, boq_ref, unit, done_qty) VALUES (?,?,?,?,?)').run(site, name, boq, unit, done).lastInsertRowid; norms.forEach(n => db.prepare('INSERT INTO activity_norms (activity_id, item_id, norm) VALUES (?,?,?)').run(id, ...n)); return id; };
    const a1 = act('RCC M25 slab – 5th floor', 'BOQ 4.2', 'cum', 42, [[cem, 8], [sand, 0.45], [agg, 0.9]]);
    const a3 = act('Column reinforcement – 6th floor', 'BOQ 5.3', 'MT', 6.2, [[steel, 1.03]]);
    const admin = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`).get();
    const by = admin ? admin.id : db.prepare(`INSERT INTO users (name, mobile, pin_hash, role) VALUES ('Demo Admin','9000000001',?, 'admin')`).run(hashPin('111111')).lastInsertRowid;
    const mk = (name, mobile, role, vendor) => { const id = db.prepare('INSERT INTO users (name, mobile, pin_hash, role, vendor_id) VALUES (?,?,?,?,?)').run(name, mobile, hashPin('111111'), role, vendor || null).lastInsertRowid; db.prepare('INSERT INTO user_sites VALUES (?,?)').run(id, site); return id; };
    const store = mk('Demo Storekeeper', '9000000002', 'store');
    const eng = mk('Demo Site Engineer', '9000000003', 'engineer');
    mk('Demo Labour Supplier', '9000000004', 'supplier', vl);
    mk('Demo Project Manager', '9000000005', 'pm');
    mk('Demo Client', '9000000006', 'client');
    const g = (po_, item, qty, vendor, day) => db.prepare('INSERT INTO grn (site_id, item_id, qty, po_id, vendor_id, vehicle, day, created_by) VALUES (?,?,?,?,?,?,?,?)').run(site, item, qty, po_, vendor, 'UP16 BT 2231', day, store);
    g(p1, cem, 400, sg, dayAgo(6)); g(p1, cem, 380, sg, dayAgo(2)); g(p2, steel, 6, bs, dayAgo(5)); g(p3, sand, 30, ys, dayAgo(4)); g(p3, agg, 30, ys, dayAgo(4));
    const is = (item, qty, a, day) => db.prepare('INSERT INTO issues (site_id, item_id, qty, activity_id, issued_to, day, created_by) VALUES (?,?,?,?,?,?,?)').run(site, item, qty, a, 'Pour crew', day, store);
    is(cem, 352, a1, dayAgo(1)); is(sand, 19.2, a1, dayAgo(1)); is(agg, 38.1, a1, dayAgo(1)); is(steel, 6.45, a3, dayAgo(3));
    const gang = (vendor, trade, planned, a, norm, unit) => db.prepare('INSERT INTO gangs (site_id, vendor_id, trade, planned, activity_id, norm, norm_unit) VALUES (?,?,?,?,?,?,?)').run(site, vendor, trade, planned, a, norm, unit).lastInsertRowid;
    const gv = gang(vl, 'Helpers', 6, null, null, ''), gs = gang(sc, 'Bar benders', 4, a3, 0.12, 'MT');
    const names = ['Ramesh Kumar', 'Suresh Yadav', 'Mahesh Prasad', 'Rajesh Singh', 'Dinesh Paswan', 'Mukesh Mandal', 'Rakesh Sahni', 'Naresh Ram', 'Sunil Das', 'Anil Mahto'];
    names.forEach((n, i) => { const id = db.prepare('INSERT INTO workers (gang_id, name, code) VALUES (?,?,?)').run(i < 6 ? gv : gs, n, 'TMP' + i).lastInsertRowid; db.prepare('UPDATE workers SET code = ? WHERE id = ?').run('W' + (1000 + Number(id)), id); });
    const b = db.prepare('INSERT INTO bills (site_id, vendor_id, po_id, invoice_no, invoice_date, created_by) VALUES (?,?,?,?,?,?)').run(site, sg, p1, 'SGT/2211', dayAgo(1), by).lastInsertRowid;
    db.prepare('INSERT INTO bill_lines (bill_id, item_id, qty, rate) VALUES (?,?,?,?)').run(b, cem, 800, 385);
    const b3 = db.prepare('INSERT INTO bills (site_id, vendor_id, po_id, invoice_no, invoice_date, created_by) VALUES (?,?,?,?,?,?)').run(site, ys, p3, 'YSC/451', dayAgo(2), by).lastInsertRowid;
    db.prepare('INSERT INTO bill_lines (bill_id, item_id, qty, rate) VALUES (?,?,?,?)').run(b3, sand, 30, 1950);
    db.prepare('INSERT INTO bill_lines (bill_id, item_id, qty, rate) VALUES (?,?,?,?)').run(b3, agg, 30, 1450);
    db.prepare(`INSERT INTO expenses (site_id, category, description, amount, status, day, created_by) VALUES (?,?,?,?,?,?,?)`).run(site, 'Fuel', 'Diesel for DG set, 40 L', 3720, 'pending', today, by);

    // Plan: activities with planned quantity and dates, about three weeks of daily progress and manpower.
    const P = require('./plan');
    const isWork = d => P.isWorkDay(d, '1111110');
    const plan = (id, grp, qty, start, finish, rate, seq) => db.prepare('UPDATE activities SET grp = ?, planned_qty = ?, start_day = ?, finish_day = ?, rate = ?, seq = ?, opening_qty = 0, done_qty = 0 WHERE id = ?').run(grp, qty, start, finish, rate, seq, id);
    plan(a1, 'Tower B – 5th floor', 120, dayAgo(20), P.addDays(today, 10), 8850, 1);
    plan(a3, 'Tower B – 6th floor', 18, dayAgo(10), P.addDays(today, 14), 96000, 1);
    const a4 = act('Brick work 230 mm in CM 1:6', 'BOQ 6.1', 'cum', 0, [[cem, 1.25], [sand, 0.27]]);
    plan(a4, 'Tower B – 4th floor', 160, dayAgo(25), P.addDays(today, 20), 6300, 1);
    const a5 = act('Internal plaster 12 mm CM 1:6', 'BOQ 13.1', 'sqm', 0, []);
    plan(a5, 'Tower B – 3rd floor', 2400, P.addDays(today, 3), P.addDays(today, 40), 310, 1);
    const a6 = act('Terrace waterproofing', 'BOQ 22.4', 'sqm', 0, []);
    plan(a6, 'Tower B – Terrace', 300, dayAgo(40), dayAgo(15), 520, 1);
    const gm = gang(sc, 'Masons', 5, a4, 1.1, 'cum');
    const prog = db.prepare('INSERT INTO progress (site_id, activity_id, day, qty, remarks, created_by) VALUES (?,?,?,?,?,?)');
    const dep = db.prepare('INSERT INTO deployment (site_id, activity_id, day, gang_id, trade, workers) VALUES (?,?,?,?,?,?)');
    let wpDays = 0; for (let k = 40; k >= 16; k--) if (isWork(dayAgo(k))) wpDays++;
    let wpLeft = 300, wpN = 0;
    for (let k = 40; k >= 0; k--) {
      const d = dayAgo(k); if (!isWork(d)) continue;
      if (k >= 16 && k <= 40) { wpN++; const wq = wpN === wpDays ? Math.round(wpLeft * 1000) / 1000 : Math.round(300 / wpDays * 1000) / 1000; wpLeft -= wq; prog.run(site, a6, d, wq, k === 16 ? 'Terrace complete, ponding test passed' : '', eng); dep.run(site, a6, d, 0, 'Waterproofing applicators', 4); dep.run(site, a6, d, gv, 'Helpers', 2); }
      if (k <= 25) {   // brickwork: steady but a little under plan
        const q = [4.2, 3.6, 4.8, 3.9, 0, 4.4][k % 6]; prog.run(site, a4, d, q, q ? '' : 'Bricks not delivered – crew on curing', eng);
        dep.run(site, a4, d, gm, 'Masons', q ? 4 : 0.5); dep.run(site, a4, d, gv, 'Helpers', q ? 4 : 2);
      }
      if (k <= 10) { prog.run(site, a3, d, [0.42, 0.5, 0.46][k % 3], '', eng); dep.run(site, a3, d, gs, 'Bar benders', 4); }
    }
    prog.run(site, a1, dayAgo(9), 22, 'Bay 1 poured', eng); dep.run(site, a1, dayAgo(9), 0, 'Masons (own)', 6); dep.run(site, a1, dayAgo(9), gv, 'Helpers', 6);
    prog.run(site, a1, dayAgo(1), 20, 'Bay 2 poured – pump breakdown for 2 hours', eng); dep.run(site, a1, dayAgo(1), 0, 'Masons (own)', 6); dep.run(site, a1, dayAgo(1), gv, 'Helpers', 6);
    [a1, a3, a4, a6].forEach(id => P.recompute(db, id));
    is(cem, 90, a4, dayAgo(12)); is(sand, 12, a4, dayAgo(12)); is(cem, 40, a4, dayAgo(4));
    db.prepare('INSERT INTO targets (activity_id, period, start_day, qty, set_by) VALUES (?,?,?,?,?)').run(a4, 'week', P.periodRange('week', today).from, 30, by);
  })();
  if (require.main === module) console.log('Demo site added. Demo logins (PIN 111111 for all): storekeeper 9000000002, site engineer 9000000003, labour supplier 9000000004, project manager 9000000005, client 9000000006.');
  if (require.main === module) console.log('Workers in the demo are not face-enrolled yet: log in as the site engineer and enrol them first.');
}

module.exports = { createAdmin, demo };

if (require.main === module) {
  const db = open(config.load().dbPath);
  const cmd = args[0];
  if (cmd === 'create-admin') createAdmin(db);
  else if (cmd === 'demo') demo(db);
  else if (cmd === 'import-dar') {
    const file = args[1];
    if (!file) { console.error('Usage: node server/setup.js import-dar data/dar/dar-2023.json'); process.exit(1); }
    const r = require('./dar').importDar(db, JSON.parse(require('fs').readFileSync(file, 'utf8')));
    console.log(`DAR loaded: ${r.edition} (${r.items} items).`);
  }
  else { console.log('Commands: create-admin, demo, import-dar <file.json>'); process.exit(1); }
}
