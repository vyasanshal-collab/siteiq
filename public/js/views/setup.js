import { get, post, put } from '../api.js';
import { $, $$, esc, toast, openSheet, closeSheet, showError } from '../ui.js';

// Admin set-up screens, driven by one config per master list.
const S = {
  sites: { title: 'Sites', url: '/api/admin/sites', fields: [
    { k: 'name', label: 'Site name', type: 'text', req: true },
    { k: 'address', label: 'Address', type: 'text' },
    { k: 'lat', label: 'Latitude (site centre)', type: 'number', hint: 'In Google Maps, long-press the middle of the site; copy the two numbers shown. First is latitude.' },
    { k: 'lng', label: 'Longitude (site centre)', type: 'number', hint: 'Second number. Without these, the site boundary is not checked at face check-in.' },
    { k: 'radius_m', label: 'Check-in boundary radius (metres)', type: 'number', def: 250 },
    { k: 'tolerance_pct', label: 'Material variance tolerance (%)', type: 'number', def: 3 },
    { k: 'expense_auto_limit', label: 'Expenses auto-approved up to (₹)', type: 'number', def: 2000 },
    { k: 'work_days', label: 'Working days (for planning)', type: 'select', options: [['1111110', 'Monday to Saturday (Sunday off)'], ['1111111', 'All 7 days'], ['1111100', 'Monday to Friday']] },
    { k: 'active', label: 'Active', type: 'check', def: true }],
    show: r => [r.name, `${r.lat != null ? 'Boundary set' : 'No location set'} · tolerance ${r.tolerance_pct}% · auto-approve ₹${r.expense_auto_limit}`] },
  users: { title: 'People and logins', url: '/api/admin-users', fields: [
    { k: 'name', label: 'Name', type: 'text', req: true },
    { k: 'mobile', label: 'Mobile number (login)', type: 'text', req: true },
    { k: 'role', label: 'Role', type: 'select', options: [['store', 'Storekeeper'], ['engineer', 'Site engineer'], ['pm', 'Project manager (oversees engineers on their sites)'], ['client', 'Client (sees project progress only)'], ['supplier', 'Labour supplier'], ['admin', 'Admin (all sites, approvals, set-up)']] },
    { k: 'vendor_id', label: 'Labour supplier company', type: 'select', ref: 'vendors', filter: v => v.kind === 'labour', blank: true, hint: 'Only for the Labour supplier role.' },
    { k: 'site_ids', label: 'Sites', type: 'multi', ref: 'sites' },
    { k: 'pin', label: 'PIN (6 digits)', type: 'pin', hint: 'Required for a new person. Leave empty to keep the current PIN. Setting it logs the person out of other phones.' },
    { k: 'active', label: 'Active (can log in)', type: 'check', def: true }],
    show: (r, lk) => [r.name, `${{ store: 'Storekeeper', engineer: 'Site engineer', pm: 'Project manager', client: 'Client', supplier: 'Labour supplier', admin: 'Admin' }[r.role]} · ${r.mobile}${r.active ? '' : ' · inactive'}${r.site_ids.length ? ' · ' + r.site_ids.map(id => (lk.sites.find(s => s.id === id) || {}).name).join(', ') : ''}`] },
  vendors: { title: 'Vendors and labour suppliers', url: '/api/admin/vendors', fields: [
    { k: 'name', label: 'Name', type: 'text', req: true },
    { k: 'kind', label: 'Type', type: 'select', options: [['material', 'Material supplier'], ['labour', 'Labour supplier'], ['service', 'Service']] },
    { k: 'phone', label: 'Phone', type: 'text' }, { k: 'gstin', label: 'GSTIN', type: 'text' },
    { k: 'active', label: 'Active', type: 'check', def: true }],
    show: r => [r.name, { material: 'Material supplier', labour: 'Labour supplier', service: 'Service' }[r.kind] + (r.active ? '' : ' · inactive')] },
  items: { title: 'Materials', url: '/api/admin/items', fields: [
    { k: 'name', label: 'Material name', type: 'text', req: true, hint: 'e.g. Cement OPC 53' },
    { k: 'unit', label: 'Unit', type: 'text', req: true, hint: 'bags, MT, cum, nos, sqm, kg, ltr…' },
    { k: 'active', label: 'Active', type: 'check', def: true }],
    show: r => [r.name, r.unit + (r.active ? '' : ' · inactive')] },
  pos: { title: 'Purchase orders', url: '/api/admin/pos', fields: [
    { k: 'site_id', label: 'Site', type: 'select', ref: 'sites', siteDefault: true },
    { k: 'po_no', label: 'PO number', type: 'text', req: true },
    { k: 'vendor_id', label: 'Vendor', type: 'select', ref: 'vendors', filter: v => v.kind === 'material' },
    { k: 'po_date', label: 'PO date', type: 'date' },
    { k: 'active', label: 'Open (can receive against it)', type: 'check', def: true }],
    lines: { label: 'Materials on this PO', fields: [{ k: 'item_id', label: 'Material', type: 'select', ref: 'items' }, { k: 'qty', label: 'Qty', type: 'number' }, { k: 'rate', label: 'Rate ₹', type: 'number' }] },
    siteScoped: true,
    show: (r, lk) => [`${r.po_no} · ${(lk.vendors.find(v => v.id === r.vendor_id) || {}).name || ''}`, `${r.lines.length} materials${r.active ? '' : ' · closed'}`] },
  activities: { title: 'Work items, plan and norms', url: '/api/admin/activities', fields: [
    { k: 'site_id', label: 'Site', type: 'select', ref: 'sites', siteDefault: true },
    { k: 'grp', label: 'Group (block, floor or stage)', type: 'text', hint: 'e.g. Tower B – 5th floor. Activities are listed by group.' },
    { k: 'name', label: 'Work item', type: 'text', req: true, hint: 'e.g. RCC M25 slab – 5th floor' },
    { k: 'unit', label: 'Unit of work', type: 'text', req: true, hint: 'cum, sqm, MT…' },
    { k: 'planned_qty', label: 'Planned quantity (total scope)', type: 'number', def: 0 },
    { k: 'start_day', label: 'Planned start', type: 'date' },
    { k: 'finish_day', label: 'Planned finish', type: 'date' },
    { k: 'rate', label: 'Rate ₹ per unit (optional)', type: 'number', hint: 'Contract or DAR rate. Used to show the value of work done and to weight overall progress.' },
    { k: 'boq_ref', label: 'BOQ reference', type: 'text' },
    { k: 'dar_code', label: 'DAR item code (optional)', type: 'text', hint: 'e.g. 5.1.3 – links to the analysis in Rates.' },
    { k: 'opening_qty', label: 'Work done before daily entries began', type: 'number', def: 0, hint: 'Daily progress entries are added to this.' },
    { k: 'seq', label: 'Order in list', type: 'number', def: 0 },
    { k: 'active', label: 'Active', type: 'check', def: true }],
    lines: { label: 'Material norms (material per unit of work)', fields: [{ k: 'item_id', label: 'Material', type: 'select', ref: 'items' }, { k: 'norm', label: 'Norm', type: 'number' }] },
    siteScoped: true,
    show: r => [`${r.grp ? r.grp + ' · ' : ''}${r.name}`, `${r.planned_qty ? `${r.planned_qty} ${r.unit} planned` : 'No plan'}${r.start_day ? ` · ${r.start_day} to ${r.finish_day || '?'}` : ''} · done ${r.done_qty} ${r.unit} · ${r.lines.length} norms`] },
  gangs: { title: 'Labour gangs', url: '/api/admin/gangs', fields: [
    { k: 'site_id', label: 'Site', type: 'select', ref: 'sites', siteDefault: true },
    { k: 'vendor_id', label: 'Labour supplier', type: 'select', ref: 'vendors', filter: v => v.kind === 'labour' },
    { k: 'trade', label: 'Trade', type: 'text', req: true, hint: 'Masons, Helpers, Bar benders…' },
    { k: 'planned', label: 'Planned headcount per day', type: 'number', def: 0 },
    { k: 'activity_id', label: 'Main work item (for productivity)', type: 'select', ref: 'activities', blank: true, siteFilter: true },
    { k: 'norm', label: 'Output norm per worker-day', type: 'number', hint: 'e.g. 1.0 cum brickwork per mason. Leave empty for support labour.' },
    { k: 'norm_unit', label: 'Output unit', type: 'text' },
    { k: 'active', label: 'Active', type: 'check', def: true }],
    siteScoped: true,
    show: (r, lk) => [`${(lk.vendors.find(v => v.id === r.vendor_id) || {}).name || ''} · ${r.trade}`, `Plan ${r.planned}/day${r.norm ? ` · norm ${r.norm} ${r.norm_unit}` : ''}${r.active ? '' : ' · inactive'}`] },
  workers: { title: 'Workers', url: '/api/admin/workers', fields: [
    { k: 'gang_id', label: 'Gang', type: 'select', ref: 'gangs', siteFilter: true },
    { k: 'name', label: 'Worker name', type: 'text', req: true },
    { k: 'code', label: 'Worker code', type: 'text', hint: 'Leave empty to create one automatically.' },
    { k: 'active', label: 'Active (unticking deletes their face data)', type: 'check', def: true }],
    show: (r, lk) => { const g = lk.gangs.find(x => x.id === r.gang_id) || {}; return [`${r.name} · ${r.code}`, `${g.trade || ''} · ${r.enrolled ? 'Face enrolled' : 'Not enrolled'}${r.active ? '' : ' · inactive'}`]; },
    gangScoped: true },
};

const SECTIONS = [['sites', 'Sites'], ['users', 'People and logins'], ['vendors', 'Vendors and labour suppliers'], ['items', 'Materials'], ['stock', 'Opening stock and minimum levels'],
  ['pos', 'Purchase orders'], ['activities', 'Work items, plan and norms'], ['plan-import', 'Import plan from Excel (CSV)'], ['gangs', 'Labour gangs'], ['workers', 'Workers'], ['exports', 'Download data (CSV)'], ['audit', 'Activity log']];

let lk = {};
async function lookups() {
  const [sites, vendors, items, activities, gangs] = await Promise.all(['sites', 'vendors', 'items', 'activities', 'gangs'].map(k => get('/api/admin/' + k)));
  lk = { sites: sites.rows, vendors: vendors.rows, items: items.rows, activities: activities.rows, gangs: gangs.rows };
  lk.gangs.forEach(g => { g.name = `${(lk.vendors.find(v => v.id === g.vendor_id) || {}).name || ''} · ${g.trade}`; });
  lk.items.forEach(i => { i.name = `${i.name} (${i.unit})`; });
  return lk;
}

function input(f, val, siteId) {
  const id = `fx-${f.k}`;
  const v = val === undefined || val === null ? (f.def !== undefined ? f.def : '') : val;
  if (f.type === 'check') return `<label class="check"><input type="checkbox" id="${id}" data-k="${f.k}" ${v ? 'checked' : ''}><span>${esc(f.label)}</span></label>`;
  let ctl;
  if (f.type === 'select') {
    let list = f.options ? f.options.map(([value, label]) => ({ id: value, name: label })) : (lk[f.ref] || []).filter(f.filter || (() => true));
    if (f.siteFilter && siteId) list = list.filter(x => x.site_id === undefined || x.site_id === siteId);
    const cur = v === '' && f.siteDefault ? siteId : v;
    ctl = `<select id="${id}" data-k="${f.k}">${f.blank ? '<option value="">None</option>' : ''}${list.map(o => `<option value="${esc(o.id)}" ${String(o.id) === String(cur) ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`;
  } else if (f.type === 'multi') {
    const set = new Set(v || []);
    ctl = `<div class="stack" id="${id}" data-k="${f.k}" data-multi>${lk.sites.map(s => `<label class="check"><input type="checkbox" value="${s.id}" ${set.has(s.id) ? 'checked' : ''}><span>${esc(s.name)}</span></label>`).join('')}</div>`;
  } else if (f.type === 'pin') ctl = `<input id="${id}" data-k="${f.k}" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password">`;
  else ctl = `<input id="${id}" data-k="${f.k}" type="${f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}" ${f.type === 'number' ? 'step="any" inputmode="decimal"' : ''} value="${esc(v)}">`;
  return `<div class="field"><label for="${id}">${esc(f.label)}</label>${ctl}${f.hint ? `<span class="hint">${esc(f.hint)}</span>` : ''}</div>`;
}

function lineRow(cfg, l = {}) {
  return `<div class="card" data-lrow><div class="btns" style="grid-template-columns:repeat(${cfg.fields.length},1fr)">${cfg.fields.map(f => {
    if (f.type === 'select') return `<div class="field"><label>${esc(f.label)}</label><select data-lk="${f.k}">${(lk[f.ref] || []).filter(x => x.active !== 0).map(o => `<option value="${o.id}" ${o.id === l[f.k] ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></div>`;
    return `<div class="field"><label>${esc(f.label)}</label><input data-lk="${f.k}" type="number" step="any" min="0" value="${l[f.k] == null ? '' : l[f.k]}"></div>`;
  }).join('')}</div><button type="button" class="btn sm danger" data-act="del-line" style="align-self:flex-start">Remove</button></div>`;
}

function form(key, row, app) {
  const cfg = S[key];
  openSheet(`<h2>${row ? 'Edit' : 'Add'} · ${esc(cfg.title)}</h2><form id="f-setup" class="stack" novalidate data-key="${key}" data-id="${row ? row.id : ''}">
    ${cfg.fields.map(f => input(f, row ? row[f.k] : undefined, row && row.site_id ? row.site_id : app.siteId)).join('')}
    ${cfg.lines ? `<h3>${esc(cfg.lines.label)}</h3><div id="lines" class="stack">${(row ? row.lines : [{}]).map(l => lineRow(cfg.lines, l)).join('')}</div><button type="button" class="btn" data-act="add-line">+ Add line</button>` : ''}
    <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
}

function readForm(f, cfg) {
  const body = {};
  cfg.fields.forEach(fd => {
    const el = f.querySelector(`[data-k="${fd.k}"]`);
    if (!el) return;
    if (fd.type === 'check') body[fd.k] = el.checked;
    else if (fd.type === 'multi') body[fd.k] = $$('input:checked', el).map(x => Number(x.value));
    else if (fd.type === 'pin') { if (el.value) body[fd.k] = el.value; }
    else body[fd.k] = el.value.trim();
  });
  if (cfg.lines) body.lines = $$('[data-lrow]', f).map(r => { const l = {}; $$('[data-lk]', r).forEach(x => { l[x.dataset.lk] = x.tagName === 'SELECT' ? Number(x.value) : x.value; }); return l; });
  return body;
}

async function renderList(app, key) {
  const cfg = S[key];
  await lookups();
  const data = await get(cfg.url);
  let rows = data.rows;
  if (cfg.siteScoped) rows = rows.filter(r => r.site_id === app.siteId);
  if (cfg.gangScoped) rows = rows.filter(r => (lk.gangs.find(g => g.id === r.gang_id) || {}).site_id === app.siteId);
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm" data-go="setup" style="align-self:flex-start">‹ Setup</button>
    <div class="row between"><h1>${esc(cfg.title)}</h1><button type="button" class="btn primary" data-act="add">+ Add</button></div>
    ${cfg.siteScoped || cfg.gangScoped ? '<p class="small muted">For the site selected at the top.</p>' : ''}
    ${key === 'workers' ? '<button type="button" class="btn" data-act="bulk">Add several workers at once</button>' : ''}</section>
    <section class="card"><div class="list">${rows.length ? rows.map(r => { const [a, b] = cfg.show(r, lk); return `<button type="button" class="li" data-row="${r.id}"><span class="main"><b>${esc(a)}</b><span>${esc(b)}</span></span><span class="muted">Edit ›</span></button>`; }).join('') : '<p class="small muted">Nothing added yet.</p>'}</div></section>`;
  app.setHandlers({
    click(e, t) {
      if (t.dataset.act === 'add') form(key, null, app);
      if (t.dataset.row) form(key, rows.find(r => r.id === Number(t.dataset.row)), app);
      if (t.dataset.act === 'add-line') $('#lines').insertAdjacentHTML('beforeend', lineRow(cfg.lines));
      if (t.dataset.act === 'del-line') t.closest('[data-lrow]').remove();
      if (t.dataset.act === 'bulk') {
        const gangs = lk.gangs.filter(g => g.site_id === app.siteId && g.active);
        openSheet(`<h2>Add several workers</h2><form id="f-bulk" class="stack" novalidate>
          <div class="field"><label for="bk-gang">Gang</label><select id="bk-gang">${gangs.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
          <div class="field"><label for="bk-names">Names, one per line</label><textarea id="bk-names" rows="8"></textarea></div>
          <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Add workers</button></div></form>`);
      }
    },
    async submit(e, f) {
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        if (f.id === 'f-bulk') {
          const names = $('#bk-names').value.split('\n').map(s => s.trim()).filter(Boolean);
          if (!names.length) return showError(f, 'Type at least one name.');
          for (const n of names) await post(cfg.url, { gang_id: Number($('#bk-gang').value), name: n, active: true });
          closeSheet(); toast(`${names.length} workers added. Enrol their faces from the Labour screen.`); app.refresh(); return;
        }
        const body = readForm(f, cfg);
        if (f.dataset.id) await put(`${cfg.url}/${f.dataset.id}`, body); else await post(cfg.url, body);
        if (key === 'sites') await app.reloadSites();
        closeSheet(); toast('Saved'); app.refresh();
      } catch (err) { showError(f, err.message); } finally { btn.disabled = false; }
    },
  });
}

async function renderStock(app) {
  await lookups();
  const d = await get(`/api/admin/sites/${app.siteId}/items`);
  const rows = d.rows;
  const rowHtml = r => `<div class="card" data-srow="${r.item_id}"><b>${esc(r.name)} <span class="muted">(${esc(r.unit)})</span></b><div class="btns">
    <div class="field"><label>Opening stock</label><input type="number" step="any" min="0" data-o value="${r.opening_qty}"></div>
    <div class="field"><label>Minimum level</label><input type="number" step="any" min="0" data-m value="${r.min_qty}"></div></div></div>`;
  const missing = lk.items.filter(i => i.active && !rows.some(r => r.item_id === i.id));
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm" data-go="setup" style="align-self:flex-start">‹ Setup</button>
    <h1>Opening stock and minimum levels</h1><p class="small muted">For the site selected at the top. Opening stock is what was on site before you started using the app.</p></section>
    <div id="srows" class="stack">${rows.map(rowHtml).join('') || '<p class="small muted">No materials at this site yet.</p>'}</div>
    ${missing.length ? `<section class="card"><div class="field"><label for="st-add">Add a material to this site</label><select id="st-add"><option value="">Choose…</option>${missing.map(i => `<option value="${i.id}">${esc(i.name)}</option>`).join('')}</select></div></section>` : ''}
    <button type="button" class="btn primary" data-act="save-stock">Save</button>`;
  app.setHandlers({
    change(e, t) {
      if (t.id === 'st-add' && t.value) {
        const it = lk.items.find(i => i.id === Number(t.value));
        $('#srows').insertAdjacentHTML('beforeend', rowHtml({ item_id: it.id, name: it.name, unit: '', opening_qty: 0, min_qty: 0 }));
        t.querySelector(`option[value="${it.id}"]`).remove(); t.value = '';
      }
    },
    async click(e, t) {
      if (t.dataset.act !== 'save-stock') return;
      const body = { rows: $$('[data-srow]').map(c => ({ item_id: Number(c.dataset.srow), opening_qty: Number(c.querySelector('[data-o]').value) || 0, min_qty: Number(c.querySelector('[data-m]').value) || 0 })) };
      try { await put(`/api/admin/sites/${app.siteId}/items`, body); toast('Stock set-up saved'); app.refresh(); } catch (err) { toast(err.message, 'bad'); }
    },
  });
}

export async function render(app, route) {
  const key = route.startsWith('setup-') ? route.slice(6) : null;
  if (key && S[key]) return renderList(app, key);
  if (key === 'stock') return renderStock(app);
  if (key === 'exports') {
    app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm" data-go="setup" style="align-self:flex-start">‹ Setup</button><h1>Download data</h1>
      <p class="small muted">CSV files for the site selected at the top. They open in Excel and can be imported into Tally.</p></section>
      <section class="card"><div class="list">${[['receipts', 'Material receipts (GRN)'], ['issues', 'Material issues'], ['attendance', 'Attendance (face check-ins)'], ['expenses', 'Site expenses'], ['bills', 'Vendor bills']]
        .map(([k, l]) => `<div class="li"><span class="main"><b>${l}</b></span><a class="btn sm" href="/api/sites/${app.siteId}/export/${k}">Download</a></div>`).join('')}</div></section>`;
    return;
  }
  if (key === 'audit') {
    const d = await get('/api/admin-audit');
    app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm" data-go="setup" style="align-self:flex-start">‹ Setup</button><h1>Activity log</h1><p class="small muted">Last 300 actions by anyone.</p></section>
      <section class="card"><div class="list">${d.rows.map(r => `<div class="li"><span class="main"><b>${esc(r.action.replace(/_/g, ' '))}${r.entity ? ' · ' + esc(r.entity) + ' ' + esc(r.entity_id || '') : ''}</b><span>${esc(r.user || 'System')} · ${esc(r.at)} UTC</span></span></div>`).join('')}</div></section>`;
    return;
  }
  app.view.innerHTML = `<section class="stack"><h1>Setup</h1><p class="small muted">Set up once, then keep it current. Suggested order: sites, materials, opening stock, vendors, purchase orders, work items, labour gangs, workers, people.</p></section>
    <section class="card"><div class="list">${SECTIONS.map(([k, l]) => `<button type="button" class="li" data-go="${k.startsWith('plan') ? k : 'setup-' + k}"><span class="main"><b>${l}</b></span><span class="muted">›</span></button>`).join('')}</div></section>`;
}
