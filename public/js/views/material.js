import { get, patch, sendOrQueue } from '../api.js';
import { $, esc, qty, fmtDay, toast, openSheet, closeSheet, showError, fileToJpeg, opts } from '../ui.js';

let forms = null; // cached form data for the current site
async function loadForms(app) { forms = await get(app.siteUrl('/material-forms')); forms._site = app.siteId; return forms; }

export async function openReceive(app) {
  const f = forms && forms._site === app.siteId ? forms : await loadForms(app);
  openSheet(`<h2>Receive material (GRN)</h2>
    <form id="f-grn" class="stack" novalidate>
    <div class="field"><label for="g-po">Purchase order</label><select id="g-po">${opts(f.pos, '', p => `${p.po_no} · ${p.vendor}`)}<option value="">No PO (local purchase)</option></select></div>
    <div class="field" id="g-vendor-wrap" hidden><label for="g-vendor">Vendor</label><select id="g-vendor"><option value="">Not known</option>${opts(f.vendors, '')}</select></div>
    <div class="field"><label for="g-item">Material</label><select id="g-item"></select></div>
    <div class="field"><label for="g-qty">Quantity received</label><input id="g-qty" type="number" inputmode="decimal" step="any" min="0"><span class="hint" id="g-hint"></span></div>
    <div class="field"><label for="g-veh">Vehicle number</label><input id="g-veh" autocomplete="off" maxlength="20" placeholder="e.g. UP16 BT 2231"></div>
    <div class="field"><label for="g-photo">Photo of challan</label><input id="g-photo" type="file" accept="image/*" capture="environment"></div>
    <p class="err" hidden></p>
    <div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save GRN</button></div></form>`);
  fillGrnItems();
}
function fillGrnItems() {
  const poId = $('#g-po').value;
  const po = forms.pos.find(p => String(p.id) === poId);
  $('#g-vendor-wrap').hidden = !!po;
  const list = po ? po.lines.map(l => ({ id: l.item_id, name: l.item })) : forms.items.map(i => ({ id: i.item_id, name: i.name }));
  $('#g-item').innerHTML = opts(list, '');
  grnHint();
}
function grnHint() {
  const poId = $('#g-po').value, itemId = Number($('#g-item').value);
  const item = forms.items.find(i => i.item_id === itemId);
  const po = forms.pos.find(p => String(p.id) === poId);
  const line = po && po.lines.find(l => l.item_id === itemId);
  $('#g-hint').textContent = item ? `${item.unit}${line ? ` · PO ${qty(line.ordered, item.unit)}, received so far ${qty(line.received, item.unit)}` : ''}` : '';
}

export async function openIssue(app) {
  const f = forms && forms._site === app.siteId ? forms : await loadForms(app);
  if (!f.activities.length) { toast('No work activities are set up for this site yet. Ask the admin.', 'bad'); return; }
  openSheet(`<h2>Issue material to work</h2>
    <form id="f-issue" class="stack" novalidate>
    <div class="field"><label for="i-act">Work (BOQ activity)</label><select id="i-act">${opts(f.activities, '')}</select></div>
    <div class="field"><label for="i-item">Material</label><select id="i-item"></select></div>
    <div class="field"><label for="i-qty">Quantity issued</label><input id="i-qty" type="number" inputmode="decimal" step="any" min="0"><span class="hint" id="i-hint"></span></div>
    <div class="field"><label for="i-to">Issued to</label><input id="i-to" list="i-to-list" maxlength="80" placeholder="Contractor or crew"><datalist id="i-to-list">${f.gangs.map(g => `<option value="${esc(g.name)}">`).join('')}</datalist></div>
    <p class="err" hidden></p>
    <div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save issue</button></div></form>`);
  fillIssueItems();
}
function fillIssueItems() {
  const a = forms.activities.find(x => String(x.id) === $('#i-act').value);
  const ids = a && a.item_ids.length ? a.item_ids : forms.items.map(i => i.item_id);
  $('#i-item').innerHTML = opts(forms.items.filter(i => ids.includes(i.item_id)).map(i => ({ id: i.item_id, name: i.name })), '');
  issueHint();
}
function issueHint() {
  const item = forms.items.find(i => i.item_id === Number($('#i-item').value));
  $('#i-hint').textContent = item ? `${item.unit} · ${qty(item.stock, item.unit)} in stock` : '';
}

function openEdit(entry) {
  openSheet(`<h2>Edit ${entry.type === 'grn' ? 'receipt' : 'issue'}</h2>
    <p class="small muted">${esc(entry.item)} · ${esc(entry.vendor || entry.activity || '')}</p>
    <form id="f-edit" class="stack" novalidate data-type="${entry.type}" data-id="${entry.id}">
    <div class="field"><label for="e-qty">Quantity (${esc(entry.unit)})</label><input id="e-qty" type="number" inputmode="decimal" step="any" min="0" value="${entry.qty}"></div>
    ${entry.type === 'grn' ? `<div class="field"><label for="e-veh">Vehicle number</label><input id="e-veh" maxlength="20" value="${esc(entry.vehicle || '')}"></div>` : ''}
    <div class="field"><label for="e-why">Reason for change</label><select id="e-why">${(forms ? forms.edit_reasons : ['Counting error', 'Wrong item or quantity typed', 'Material returned', 'Other']).map(r => `<option>${esc(r)}</option>`).join('')}</select>
      <span class="hint">The first quantity stays in the history, visible to the site engineer and admin.</span></div>
    <p class="err" hidden></p>
    <div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save change</button></div></form>`);
}

/** Handlers for the receive/issue/edit sheets, shared by Home and Material. */
export function materialHandlers(app, extra = {}) {
  let entries = [];
  return {
    setEntries(list) { entries = list; },
    async click(e, t) {
      if (t.dataset.act && extra[t.dataset.act]) return extra[t.dataset.act]();
      if (t.dataset.act === 'receive') return openReceive(app);
      if (t.dataset.act === 'issue') return openIssue(app);
      if (t.dataset.edit) { const en = (extra.entries ? extra.entries() : entries).find(x => `${x.type}:${x.id}` === t.dataset.edit); if (en) openEdit(en); }
      if (t.dataset.done) {
        const a = extra.activity && extra.activity(Number(t.dataset.done));
        if (a) openSheet(`<h2>Update work done</h2><p class="small muted">${esc(a.name)} · ${esc(a.boq_ref || '')}</p>
          <form id="f-done" class="stack" novalidate data-id="${a.id}"><div class="field"><label for="d-qty">Work done to date (${esc(a.unit)})</label><input id="d-qty" type="number" inputmode="decimal" step="any" min="0" value="${a.done_qty}"><span class="hint">From the measurement book.</span></div>
          <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
      }
    },
    change(e, t) {
      if (t.id === 'g-po') fillGrnItems();
      else if (t.id === 'g-item') grnHint();
      else if (t.id === 'i-act') fillIssueItems();
      else if (t.id === 'i-item') issueHint();
    },
    async submit(e, f) {
      const btn = f.querySelector('button[type=submit]');
      try {
        btn.disabled = true;
        if (f.id === 'f-grn') {
          const q = Number($('#g-qty').value);
          if (!(q > 0)) return showError(f, 'Enter the quantity received.');
          const body = { item_id: Number($('#g-item').value), qty: q, po_id: $('#g-po').value ? Number($('#g-po').value) : null,
            vendor_id: $('#g-vendor').value ? Number($('#g-vendor').value) : null, vehicle: $('#g-veh').value.trim(), photo: await fileToJpeg($('#g-photo')) };
          const item = forms.items.find(i => i.item_id === body.item_id);
          const r = await sendOrQueue(app.siteUrl('/grn'), body, `Receipt: ${qty(q, item.unit)} ${item.unit} ${item.name}`);
          closeSheet(); forms = null;
          toast(r.queued ? 'No signal: receipt saved on this phone, will send automatically.' : (r.data.warning || `Received ${qty(q, item.unit)} ${item.unit} ${item.name}`));
          app.refresh();
        } else if (f.id === 'f-issue') {
          const q = Number($('#i-qty').value);
          if (!(q > 0)) return showError(f, 'Enter the quantity issued.');
          const item = forms.items.find(i => i.item_id === Number($('#i-item').value));
          if (q > item.stock + 1e-9 && navigator.onLine) return showError(f, `Only ${qty(item.stock, item.unit)} ${item.unit} in stock. Record the receipt first.`);
          const r = await sendOrQueue(app.siteUrl('/issues'), { item_id: item.item_id, qty: q, activity_id: Number($('#i-act').value), issued_to: $('#i-to').value.trim() }, `Issue: ${qty(q, item.unit)} ${item.unit} ${item.name}`);
          closeSheet(); forms = null;
          toast(r.queued ? 'No signal: issue saved on this phone, will send automatically.' : `Issued ${qty(q, item.unit)} ${item.unit}`);
          app.refresh();
        } else if (f.id === 'f-edit') {
          const body = { qty: Number($('#e-qty').value), reason: $('#e-why').value };
          if ($('#e-veh')) body.vehicle = $('#e-veh').value.trim();
          await patch(`/api/entries/${f.dataset.type}/${f.dataset.id}`, body);
          closeSheet(); forms = null; toast('Change saved. The first quantity is kept in the history.'); app.refresh();
        } else if (f.id === 'f-done') {
          await patch(`/api/activities/${f.dataset.id}/done`, { done_qty: Number($('#d-qty').value) });
          closeSheet(); toast('Work done updated'); app.refresh();
        }
      } catch (err) {
        showError(f, err.code === 'offline' ? 'No internet. Edits need a connection; try again when online.' : err.message);
      } finally { btn.disabled = false; }
    },
  };
}

function entryRow(e, app) {
  const ed = e.edits && e.edits.length;
  return `<div class="li"><span class="chip ${e.type === 'grn' ? 'ok' : 'neutral'}">${e.type === 'grn' ? 'In' : 'Out'}</span>
    <span class="main"><b>${esc(e.item)}</b><span>${fmtDay(e.day, app.today)} · ${e.type === 'grn' ? esc(e.vendor || 'No vendor') + ' · ' + esc(e.po_no || 'No PO') : esc(e.activity)}${app.role === 'store' ? '' : ' · ' + esc(e.by_name)}</span>
    ${ed ? `<span class="xs" style="color:var(--warn);font-weight:600;display:block">Edited ${e.edits.length}× · first entered ${qty(e.edits[0].from_qty, e.unit)} ${esc(e.unit)} · ${esc(e.edits[e.edits.length - 1].reason)}</span>` : ''}</span>
    <span class="end"><b>${e.type === 'grn' ? '+' : '−'}${qty(e.qty, e.unit)}</b><br><span class="xs muted">${esc(e.unit)}</span></span>
    ${e.can_edit ? `<button type="button" class="btn sm" data-edit="${e.type}:${e.id}">Edit</button>` : (app.role === 'store' ? '<span class="chip neutral">Locked</span>' : '')}</div>`;
}

export async function render(app, route) {
  const tab = route === 'material-recon' && app.role !== 'store' ? 'recon' : route === 'material-log' ? 'log' : 'stock';
  const head = `<section class="stack"><h1>Material</h1>
    <div class="btns"><button type="button" class="btn primary" data-act="receive">+ Receive (GRN)</button><button type="button" class="btn" data-act="issue">Issue to work</button></div>
    <div class="seg" role="group" aria-label="Material view">
      <button type="button" data-go="material" aria-pressed="${tab === 'stock'}">Stock</button>
      ${app.role === 'store' ? '' : `<button type="button" data-go="material-recon" aria-pressed="${tab === 'recon'}">Reconcile</button>`}
      <button type="button" data-go="material-log" aria-pressed="${tab === 'log'}">${app.role === 'store' ? 'My entries' : 'Entries'}</button></div></section>`;
  let entries = [], acts = [];
  const h = materialHandlers(app, { entries: () => entries, activity: id => acts.find(a => a.id === id) });
  app.setHandlers(h);

  if (tab === 'stock') {
    const d = await get(app.siteUrl('/stock'));
    app.view.innerHTML = head + `<section class="card"><div class="list">${d.items.length ? d.items.map(i => `<div class="li"><span class="main"><b>${esc(i.name)}</b><span>${app.role === 'store' ? `Minimum ${qty(i.min_qty, i.unit)} ${esc(i.unit)}` : `Received ${qty(i.received, i.unit)} · Issued ${qty(i.issued, i.unit)} · Min ${qty(i.min_qty, i.unit)}`}</span></span>
      <span class="end"><b style="font-family:var(--f-display);font-size:18px">${qty(i.stock, i.unit)}</b><br><span class="xs muted">${esc(i.unit)}</span><br>${i.below_min ? '<span class="chip warn">Below min</span>' : '<span class="chip ok">OK</span>'}</span></div>`).join('') : '<p class="small muted">No materials set up for this site yet.</p>'}</div></section>`;
  } else if (tab === 'recon') {
    const d = await get(app.siteUrl('/recon'));
    acts = d.activities;
    const chip = r => r.status === 'over' ? `<span class="chip bad">+${r.variance_pct}% over</span>` : r.status === 'under' ? `<span class="chip warn">${r.variance_pct}% under</span>` : r.status === 'ok' ? `<span class="chip ok">${r.variance_pct >= 0 ? '+' : ''}${r.variance_pct}% OK</span>` : '<span class="chip neutral">No work yet</span>';
    app.view.innerHTML = head + `<p class="small muted">Should use = work done × norm. Tolerance ±${d.tolerance_pct}%.</p>` + (acts.length ? acts.map(a => `
      <section class="card"><div class="row between top-al"><div style="min-width:0"><h3>${esc(a.name)}</h3><p class="xs muted">${esc(a.boq_ref || '')} · Work done <b>${qty(a.done_qty, a.unit)} ${esc(a.unit)}</b></p></div>
      <button type="button" class="btn sm" data-done="${a.id}">Update</button></div>
      <div class="scroll-x"><table class="tbl"><thead><tr><th>Material</th><th>Should use</th><th>Used</th><th>Variance</th></tr></thead><tbody>
      ${a.rows.map(r => `<tr><td>${esc(r.item)}<br><span class="xs muted">${r.norm} ${esc(r.unit)}/${esc(a.unit)}</span></td><td>${qty(r.should_use, r.unit)}</td><td>${qty(r.used, r.unit)}</td><td>${chip(r)}</td></tr>`).join('')}
      </tbody></table></div></section>`).join('') : '<section class="card"><p class="small muted">No work activities with norms set up yet (Setup › Work items).</p></section>');
  } else {
    const d = await get(app.siteUrl('/entries?days=30'));
    entries = d.entries;
    app.view.innerHTML = head + `<section class="card"><div class="list">${entries.length ? entries.map(e => entryRow(e, app)).join('') : '<p class="small muted">No entries in the last 30 days.</p>'}</div>
      ${app.role === 'store' ? '<p class="xs muted">You can edit today\'s entries. Older entries are locked; ask the site engineer.</p>' : ''}</section>`;
  }
}
