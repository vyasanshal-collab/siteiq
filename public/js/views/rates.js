// Rates: CPWD Delhi Analysis of Rates (DAR). Search items, read the analysis, and build a quick estimate.
// Engineers and admins only. The estimate and cost index are kept on this phone.
import { get } from '../api.js';
import { $, esc, toast, openSheet, closeSheet } from '../ui.js';

const EST_KEY = 'siteiq-dar-estimate', CI_KEY = 'siteiq-dar-cost-index';
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
const money = n => (n == null ? '–' : '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const fig = n => (n == null ? '' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 4 }));
const ci = () => Number(load(CI_KEY, 0)) || 0;
const withCi = r => (r == null ? null : r * (1 + ci() / 100));

let state = { q: '', chapter: '', edition: '', offset: 0 };
let timer = null;

export async function render(app, route) {
  if (route === 'rates-est') return renderEstimate(app);
  const m = /^rates-(\d+)$/.exec(route);
  if (m) return renderItem(app, Number(m[1]));
  return renderSearch(app);
}

async function renderSearch(app) {
  const meta = await get('/api/dar/meta' + (state.edition ? `?edition=${state.edition}` : ''));
  const est = load(EST_KEY, []);
  if (!meta.editions.length) {
    app.view.innerHTML = `<section class="stack"><h1>Rates (DAR)</h1></section>
      <section class="card"><h3>Rate data not loaded yet</h3>
      <p class="small muted">CPWD Delhi Analysis of Rates is not in this app yet. ${app.role === 'admin' ? 'Place the DAR data file in the app\'s <code>data/dar</code> folder and restart, or run <code>node server/setup.js import-dar &lt;file&gt;</code>.' : 'Ask your admin to load it.'}</p></section>`;
    return;
  }
  const ed = meta.editions.find(e => e.id === meta.edition_id);
  app.view.innerHTML = `<section class="stack">
      <div class="row between"><h1>Rates (DAR)</h1><button type="button" class="btn sm" data-go="rates-est">Estimate${est.length ? ` · ${est.length}` : ''}</button></div>
      <p class="small muted">${esc(ed.name)} · ${ed.item_count.toLocaleString('en-IN')} items${ci() ? ` · cost index ${fig(ci())}% applied` : ''}</p>
      <div class="field"><label for="r-q">Search by item code or words</label><input id="r-q" type="search" autocomplete="off" placeholder="e.g. 5.1.3 or brick work 1:6" value="${esc(state.q)}"></div>
      <div class="btns">
        <div class="field"><label for="r-ch">Chapter</label><select id="r-ch"><option value="">All chapters</option>${meta.chapters.map(c => `<option value="${esc(c.chapter)}" ${c.chapter === state.chapter ? 'selected' : ''}>${esc(c.chapter)} (${c.n})</option>`).join('')}</select></div>
        ${meta.editions.length > 1 ? `<div class="field"><label for="r-ed">Edition</label><select id="r-ed">${meta.editions.map(e => `<option value="${e.id}" ${e.id === meta.edition_id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></div>` : ''}
      </div>
      <button type="button" class="btn sm ghost" data-act="ci" style="align-self:flex-start">Cost index: ${fig(ci())}%</button>
    </section>
    <section class="card"><div id="r-res" class="list" aria-live="polite"><p class="small muted">Loading…</p></div></section>`;
  await runSearch();
  app.setHandlers({
    input(e, t) { if (t.id === 'r-q') { clearTimeout(timer); timer = setTimeout(() => { state.q = t.value; state.offset = 0; runSearch(); }, 250); } },
    change(e, t) {
      if (t.id === 'r-ch') { state.chapter = t.value; state.offset = 0; runSearch(); }
      if (t.id === 'r-ed') { state.edition = t.value; state.chapter = ''; state.offset = 0; app.refresh(); }
    },
    click(e, t) {
      if (t.dataset.act === 'more') { state.offset += 40; runSearch(true); }
      if (t.dataset.act === 'ci') costIndexSheet(app);
    },
  });

  async function runSearch(append) {
    const box = $('#r-res'); if (!box) return;
    const p = new URLSearchParams({ q: state.q, chapter: state.chapter, offset: state.offset, limit: 40 });
    if (state.edition) p.set('edition', state.edition);
    let d;
    try { d = await get('/api/dar/search?' + p); } catch (err) { box.innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
    const rows = d.items.map(i => `<button type="button" class="li" data-go="rates-${i.id}"><span class="main"><b><span class="num">${esc(i.code)}</span></b><span class="clamp">${esc(i.description)}</span></span>
      <span class="end"><b class="num">${money(withCi(i.rate))}</b><br><span class="xs muted">per ${esc(i.unit || 'unit')}</span></span></button>`).join('');
    const more = d.offset + d.items.length < d.total ? `<button type="button" class="btn block" data-act="more">Show more (${(d.total - d.offset - d.items.length).toLocaleString('en-IN')} left)</button>` : '';
    const head = `<p class="xs muted" data-head>${d.total.toLocaleString('en-IN')} item${d.total === 1 ? '' : 's'}${state.q ? ` for “${esc(state.q)}”` : ''}</p>`;
    if (append) { box.querySelector('[data-act=more]')?.remove(); box.insertAdjacentHTML('beforeend', rows + more); }
    else box.innerHTML = d.total ? head + rows + more : `<p class="small muted">No items found. Try fewer words, or search by code.</p>`;
  }
}

function costIndexSheet(app) {
  openSheet(`<h2>Cost index</h2><form id="f-ci" class="stack" novalidate>
    <p class="small muted">CPWD publishes a cost index for each place and period over the Delhi rates. Rates shown in this app are multiplied by it. Use 0 for plain DAR rates.</p>
    <div class="field"><label for="ci-v">Cost index (% over Delhi rates)</label><input id="ci-v" type="number" step="any" inputmode="decimal" value="${ci()}"></div>
    <div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Apply</button></div></form>`);
  const prev = app.handlers.submit;
  app.handlers.submit = (e, f) => {
    if (f.id !== 'f-ci') return prev && prev(e, f);
    const v = Number($('#ci-v').value);
    if (!Number.isFinite(v) || v < -50 || v > 300) { toast('Enter a percentage between -50 and 300.', 'bad'); return; }
    save(CI_KEY, v); closeSheet(); app.refresh();
  };
}

async function renderItem(app, id) {
  const { item, lines } = await get(`/api/dar/items/${id}`);
  // Group lines under their section headings, as printed in the DAR.
  const groups = [];
  lines.forEach(l => { const s = l.section || ''; if (!groups.length || groups[groups.length - 1].s !== s) groups.push({ s, rows: [] }); groups[groups.length - 1].rows.push(l); });
  const table = groups.map(g => `${g.s ? `<p class="label dar-sec">${esc(g.s)}</p>` : ''}${g.rows.map(l => {
    const total = l.qty == null && l.rate == null && l.amount != null;
    const calc = l.qty != null || l.rate != null ? `${fig(l.qty)} ${esc(l.unit || '')}${l.rate != null ? ` × ₹${fig(l.rate)}` : ''}` : '';
    return `<div class="dar-row${total ? ' sum' : ''}"><span class="main">${l.code ? `<span class="xs muted num">${esc(l.code)}</span> ` : ''}${esc(l.description || '')}${calc ? `<span class="xs muted num calc">${calc}</span>` : ''}</span><span class="num amt">${l.amount == null ? '' : fig(l.amount)}</span></div>`;
  }).join('')}`).join('');
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="rates" style="align-self:flex-start">← Rates</button>
      <p class="label">${esc(item.edition)}${item.chapter ? ' · ' + esc(item.chapter) : ''}${item.page ? ' · page ' + esc(item.page) : ''}</p>
      <h1 class="num">${esc(item.code)}</h1><p>${esc(item.description)}</p></section>
    <section class="kpis">
      <div class="kpi ok"><span class="t">DAR rate</span><span class="v num">${money(item.rate)}</span><span class="t">per ${esc(item.unit || 'unit')}</span></div>
      ${ci() ? `<div class="kpi warn"><span class="t">With cost index ${fig(ci())}%</span><span class="v num">${money(withCi(item.rate))}</span><span class="t">per ${esc(item.unit || 'unit')}</span></div>` : ''}
    </section>
    <section class="card"><div class="row between"><h3>Add to estimate</h3></div>
      <form id="f-add" class="btns" novalidate><div class="field"><label for="a-q">Quantity (${esc(item.unit || 'unit')})</label><input id="a-q" type="number" step="any" min="0" inputmode="decimal"></div><button class="btn primary" type="submit" style="align-self:flex-end">Add</button></form></section>
    <section class="card"><h3>Analysis${item.basis_qty ? ` <span class="small muted">(details of cost for ${fig(item.basis_qty)} ${esc(item.basis_unit || item.unit || '')})</span>` : ''}</h3>
      ${lines.length ? `<div class="dar-head xs muted"><span>Particulars · qty × rate</span><span>Amount ₹</span></div><div>${table}</div>`
      : '<p class="small muted">No analysis lines for this item (the DAR gives only the rate here).</p>'}
      <p class="xs muted">Figures as printed in the DAR, before the cost index. Check the item and specification against the CPWD documents before using it in a tender.</p></section>`;
  app.setHandlers({
    submit(e, f) {
      if (f.id !== 'f-add') return;
      const q = Number($('#a-q').value);
      if (!(q > 0)) { toast('Enter a quantity above 0.', 'bad'); return; }
      const est = load(EST_KEY, []);
      const ex = est.find(x => x.id === item.id);
      if (ex) ex.qty = q; else est.push({ id: item.id, code: item.code, description: item.description, unit: item.unit, rate: item.rate, qty: q });
      save(EST_KEY, est); toast(`${item.code} ${ex ? 'updated' : 'added'} in estimate`); $('#a-q').value = '';
    },
  });
}

function renderEstimate(app) {
  const est = load(EST_KEY, []);
  const tp = load('siteiq-dar-tender', 0);
  const base = est.reduce((t, x) => t + (x.rate || 0) * x.qty, 0);
  const withIndex = base * (1 + ci() / 100);
  const contract = withIndex * (1 + Number(tp) / 100);
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="rates" style="align-self:flex-start">← Rates</button><h1>Quick estimate</h1>
      <p class="small muted">Kept on this phone only. For percentage-rate contracts: the estimate at DAR rates, plus the cost index, then the tendered percentage above or below.</p></section>
    <section class="card">${est.length ? `<div>
      ${est.map((x, i) => `<div class="dar-row"><span class="main"><b class="num">${esc(x.code)}</b> <span class="xs muted clamp">${esc(x.description)}</span><span class="xs muted num calc">${fig(x.qty)} ${esc(x.unit || '')} × ₹${fig(x.rate)}</span></span><span class="num amt">${fig(Math.round((x.rate || 0) * x.qty * 100) / 100)}<br><button type="button" class="btn sm ghost" data-del="${i}" aria-label="Remove ${esc(x.code)}">Remove</button></span></div>`).join('')}
      </div>` : '<p class="small muted">No items yet. Open an item in Rates and add a quantity.</p>'}</section>
    <section class="card">
      <div class="row between"><span>Estimate at DAR rates</span><b class="num">${money(base)}</b></div>
      <div class="row between"><span>Cost index ${fig(ci())}% <button type="button" class="btn sm ghost" data-act="ci">Change</button></span><b class="num">${money(withIndex)}</b></div>
      <div class="field"><label for="t-p">Tendered percentage (+ above, − below)</label><input id="t-p" type="number" step="any" inputmode="decimal" value="${tp}"></div>
      <div class="row between"><b>Contract value</b><b class="num" id="t-v">${money(contract)}</b></div>
      ${est.length ? '<div class="btns"><button type="button" class="btn" data-act="csv">Download CSV</button><button type="button" class="btn danger" data-act="clear">Clear estimate</button></div>' : ''}
    </section>`;
  app.setHandlers({
    input(e, t) {
      if (t.id !== 't-p') return;
      const v = Number(t.value); if (!Number.isFinite(v)) return;
      save('siteiq-dar-tender', v); $('#t-v').textContent = money(withIndex * (1 + v / 100));
    },
    click(e, t) {
      if (t.dataset.del != null) { est.splice(Number(t.dataset.del), 1); save(EST_KEY, est); app.refresh(); }
      if (t.dataset.act === 'clear') { save(EST_KEY, []); app.refresh(); }
      if (t.dataset.act === 'ci') costIndexSheet(app);
      if (t.dataset.act === 'csv') {
        const q = s => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
        const v = Number(load('siteiq-dar-tender', 0));
        const rows = [['Code', 'Description', 'Unit', 'Quantity', 'DAR rate', 'Amount'].map(q).join(','),
          ...est.map(x => [x.code, x.description, x.unit, x.qty, x.rate, Math.round((x.rate || 0) * x.qty * 100) / 100].map(q).join(',')),
          '', [q('Estimate at DAR rates'), '', '', '', '', base.toFixed(2)].join(','),
          [q(`Cost index ${ci()}%`), '', '', '', '', withIndex.toFixed(2)].join(','),
          [q(`Tendered ${v}%`), '', '', '', '', (withIndex * (1 + v / 100)).toFixed(2)].join(',')];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv' }));
        a.download = 'dar-estimate.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    },
  });
}
