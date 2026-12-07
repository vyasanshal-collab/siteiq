import { get, post, put, sendOrQueue, newClientId } from '../api.js';
import { esc, fmtTime, toast, openSheet, closeSheet, showError, captureLive, getLocation } from '../ui.js';

// Attendance is recorded only by face check-in with a live camera photo.
async function faceCheckin(app, worker, gangName) {
  const loc = getLocation(); // start early; it can take a few seconds
  const photo = await captureLive({ title: `Check in: ${worker.name}`, facing: 'environment', hint: 'Face inside the oval, good light, no cap or mask.' });
  if (!photo) return;
  const where = await loc;
  const body = { worker_id: worker.id, photo, lat: where && where.lat, lng: where && where.lng, accuracy: where && where.accuracy, captured_at: new Date().toISOString(), client_id: newClientId() };
  openSheet(`<h2>Checking ${esc(worker.name)}</h2><p class="small muted">${esc(gangName)} · matching face…</p><img class="thumb" style="width:120px;height:120px" src="${photo}" alt="Check-in photo">`);
  try {
    const r = await sendOrQueue(app.siteUrl('/checkin'), body, `Face check-in: ${worker.name}`);
    if (r.queued) { closeSheet(); toast(`No signal: ${worker.name}'s check-in is saved and will be verified when online.`); return; }
    closeSheet(); toast(`${worker.name} checked in at ${fmtTime(r.data.time_in)} · ${r.data.similarity}% match`); app.refresh();
  } catch (e) {
    const msg = (e.data && e.data.message) || e.message;
    openSheet(`<h2>Not checked in</h2><p class="err">${esc(msg)}</p><p class="small muted">${esc(worker.name)} · ${esc(gangName)}</p>
      <div class="btns"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" data-retry="${worker.id}">Try again</button></div>`);
    app.refresh();
  }
}

function enrolSheet(w) {
  openSheet(`<h2>Enrol face</h2><p class="small muted">${esc(w.name)} · ${esc(w.code)}</p>
    <form id="f-enrol" class="stack" novalidate data-id="${w.id}">
    <div class="field"><label for="en-id">ID checked in person</label><input id="en-id" maxlength="40" placeholder="e.g. Aadhaar xxxx 4821"><span class="hint">Write the ID type and last 4 digits only. Never the full number.</span></div>
    <label class="check"><input type="checkbox" id="en-consent"><span>The worker has given written consent for face attendance (signed form kept in the site file).</span></label>
    <p class="err" hidden></p>
    <div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Take enrolment photo</button></div></form>`);
}

function labourHandlers(app, data) {
  const findW = id => { for (const g of data.gangs) { const w = g.workers.find(x => x.id === id); if (w) return { w, g }; } return {}; };
  return {
    async click(e, t) {
      if (t.dataset.checkin || t.dataset.retry) { const { w, g } = findW(Number(t.dataset.checkin || t.dataset.retry)); if (w) faceCheckin(app, w, `${g.vendor} · ${g.trade}`); }
      if (t.dataset.enrol) { const { w } = findW(Number(t.dataset.enrol)); if (w) enrolSheet(w); }
      if (t.dataset.review) {
        const [id, decision] = t.dataset.review.split(':');
        try { await post(`/api/attendance/${id}/review`, { decision }); toast(decision === 'ok' ? 'Check-in confirmed' : 'Check-in rejected; not counted as present'); app.refresh(); }
        catch (err) { toast(err.message, 'bad'); }
      }
      if (t.dataset.photo) openSheet(`<h2>Check-in photo</h2><img src="/api/photos/${encodeURIComponent(t.dataset.photo)}" alt="Check-in photo" style="width:100%;border-radius:10px"><button type="button" class="btn" data-close>Close</button>`);
    },
    async submit(e, f) {
      if (f.id === 'f-enrol') {
        const idc = f.querySelector('#en-id').value.trim();
        if (!idc) return showError(f, 'Record which ID you checked.');
        if (!f.querySelector('#en-consent').checked) return showError(f, 'Tick the consent box. Face data needs the worker\'s written consent.');
        const { w } = findW(Number(f.dataset.id));
        closeSheet();
        const photo = await captureLive({ title: `Enrol: ${w.name}`, facing: 'environment', hint: 'Worker alone in the frame, face straight, good light.' });
        if (!photo) return;
        try { await post(`/api/workers/${w.id}/enrol`, { photo, id_checked: idc, consent: true }); toast(`${w.name} enrolled. Face check-in is ready.`); app.refresh(); }
        catch (err) { toast(err.code === 'offline' ? 'Enrolment needs internet.' : err.message, 'bad'); }
      }
    },
    async change(e, t) {
      if (t.dataset.out) {
        try { await put(`/api/gangs/${t.dataset.out}/output`, { qty: Number(t.value) || 0 }); toast('Output saved'); app.refresh(); }
        catch (err) { toast(err.message, 'bad'); }
      }
    },
  };
}

function workerRow(w, g, app) {
  const canCheck = app.role === 'engineer' || app.role === 'admin' || app.role === 'supplier';
  let end;
  if (w.present) end = `<span class="chip ok">In ${fmtTime(w.time_in)}</span>`;
  else if (!w.enrolled) end = app.role === 'supplier' ? '<span class="chip neutral">Not enrolled</span>' : `<button type="button" class="btn sm" data-enrol="${w.id}">Enrol face</button>`;
  else end = canCheck ? `<button type="button" class="btn sm primary" data-checkin="${w.id}">Face check-in</button>` : '<span class="chip neutral">Not in</span>';
  const attempts = (w.attempts || []).map(a => {
    const tag = a.status === 'rejected' ? `<span class="chip bad">Rejected: ${esc((a.reject_reason || '').replace('_', ' '))}</span>`
      : a.review === 'to_review' ? `<span class="chip warn">Supplier phone · to review</span>` : a.review === 'rejected' ? '<span class="chip bad">Rejected on review</span>' : a.review === 'ok' ? '<span class="chip ok">Reviewed</span>' : '';
    return `<div class="row xs" style="flex-wrap:wrap;gap:6px;margin-top:4px">${fmtTime(a.time_in)} · ${esc(a.device)} · ${a.similarity == null ? '–' : a.similarity + '%'} ${tag}${a.late_sync ? ' <span class="chip neutral">sent late</span>' : ''}
      ${a.photo_id ? `<button type="button" class="btn sm ghost" data-photo="${esc(a.photo_id)}">Photo</button>` : ''}
      ${a.review === 'to_review' ? `<button type="button" class="btn sm" data-review="${a.id}:ok">Confirm</button><button type="button" class="btn sm danger" data-review="${a.id}:rejected">Reject</button>` : ''}</div>`;
  }).join('');
  return `<div class="li"><span class="main"><b>${esc(w.name)}</b><span>${esc(w.code)}${w.present ? ` · face · ${esc(w.device)}` : !w.enrolled ? ' · needs face enrolment' : ''}</span>${attempts}</span><span class="end">${end}</span></div>`;
}

export async function renderSupplier(app) {
  const d = await get(app.siteUrl('/labour'));
  const g0 = d.gangs;
  const present = g0.reduce((t, g) => t + g.present, 0), planned = g0.reduce((t, g) => t + g.planned, 0);
  app.view.innerHTML = `<section class="stack"><h1>${esc(app.me.vendor_name || 'Your workers')}</h1><p class="small muted">Attendance today</p></section>
    <section class="kpis"><div class="kpi ${present >= planned ? 'ok' : 'warn'}"><span class="v num">${present}/${planned}</span><span class="t">checked in vs requested</span></div>
      <div class="kpi ok"><span class="v num">${g0.reduce((t, g) => t + g.workers.length, 0)}</span><span class="t">workers registered</span></div></section>
    <p class="banner">Attendance is by face check-in only, inside the site boundary. This login cannot type a headcount.</p>
    ${g0.length ? g0.map(g => `<section class="card"><div class="row between"><h2>${esc(g.trade)}</h2><span class="chip neutral">${g.present}/${g.planned}</span></div>
      <div class="list">${g.workers.slice().sort((a, b) => (a.present ? 1 : 0) - (b.present ? 1 : 0)).map(w => workerRow(w, g, app)).join('') || '<p class="small muted">No workers registered. Ask the site engineer to add them.</p>'}</div></section>`).join('')
      : '<section class="card"><p class="small muted">No gangs are set up for you at this site.</p></section>'}`;
  app.setHandlers(labourHandlers(app, d));
}

export async function render(app) {
  const d = await get(app.siteUrl('/labour'));
  const present = d.gangs.reduce((t, g) => t + g.present, 0), planned = d.gangs.reduce((t, g) => t + g.planned, 0);
  app.view.innerHTML = `<section class="stack"><h1>Labour today</h1>
    <p class="small muted">${present} present of ${planned} planned. Attendance is by face check-in only.${d.geo_fence ? '' : ' <b>Site location is not set, so the site boundary is not checked. Set it in Setup › Sites.</b>'}</p></section>
    ${d.gangs.length ? d.gangs.map(g => {
      const p = g.productivity_pct, cls = p == null ? '' : p >= 95 ? '' : p >= 85 ? 'warn' : 'bad';
      return `<section class="card">
        <div class="row between top-al"><div style="min-width:0"><h3>${esc(g.vendor)} · ${esc(g.trade)}</h3><p class="xs muted">${g.activity ? esc(g.activity) : 'General support'}</p></div>
          ${g.present > g.planned ? `<span class="chip warn">${g.present - g.planned} above plan</span>` : g.present < g.planned ? `<span class="chip neutral">${g.planned - g.present} short</span>` : '<span class="chip ok">As planned</span>'}</div>
        <div class="row between"><span class="small">Present by face check-in <span class="muted">(plan ${g.planned})</span></span><b style="font-family:var(--f-display);font-size:20px">${g.present}</b></div>
        ${g.norm ? `<div class="row between"><label class="small" for="out-${g.id}">Output today (${esc(g.norm_unit)})</label><input id="out-${g.id}" data-out="${g.id}" type="number" inputmode="decimal" step="0.01" min="0" value="${g.output == null ? '' : g.output}" style="width:100px;border:1px solid var(--line);border-radius:10px;padding:8px;background:var(--surface);text-align:right"></div>
          ${p != null ? `<div class="stack" style="gap:4px"><div class="row between xs"><span class="muted">norm ${g.norm} ${esc(g.norm_unit)} per worker-day</span><b>${p}% of norm</b></div><div class="bar"><i class="${cls}" style="width:${Math.min(100, p)}%"></i></div></div>` : ''}` : ''}
        <details ${g.workers.some(w => (w.attempts || []).some(a => a.review === 'to_review' || a.status === 'rejected')) ? 'open' : ''}><summary>Workers (${g.workers.length})</summary><div class="list">${g.workers.map(w => workerRow(w, g, app)).join('')}</div></details>
      </section>`;
    }).join('') : '<section class="card"><p class="small muted">No labour gangs set up for this site (Setup › Labour gangs).</p></section>'}`;
  app.setHandlers(labourHandlers(app, d));
}
