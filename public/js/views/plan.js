// Plan: activity plan, daily/weekly/monthly tracking, targets, daily progress entry (DPR) with manpower, plan import.
// Admins and site engineers only.
import { get, post, put, sendOrQueue } from '../api.js';
import { $, $$, esc, toast, inr, showError, openSheet, closeSheet } from '../ui.js';

const st = { period: 'week', date: null, entryDay: null };
const fig = (n, d = 2) => (n == null ? '–' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: d }));
const pct = n => (n == null ? '–' : `${fig(n, 0)}%`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dlabel = (s, year) => { const [y, m, d] = s.split('-'); return `${+d} ${MONTHS[+m - 1]}${year ? ' ' + y : ''}`; };
const addDays = (s, k) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const addMonths = (s, k) => { const d = new Date(s.slice(0, 8) + '01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k); return d.toISOString().slice(0, 10); };
const STATUS = {
  done: ['ok', 'Completed'], on_track: ['ok', 'On track'], ahead: ['ok', 'Ahead'], behind: ['warn', 'Behind'],
  critical: ['bad', 'Critical'], not_started: ['neutral', 'Not started'], no_plan: ['neutral', 'No dates set'],
};
const chip = s => `<span class="chip ${STATUS[s][0]}">${STATUS[s][1]}</span>`;
const rangeLabel = (p, r) => p === 'day' ? dlabel(r.from, true) : p === 'week' ? `${dlabel(r.from)} – ${dlabel(r.to, true)}` : `${MONTHS[+r.from.slice(5, 7) - 1]} ${r.from.slice(0, 4)}`;
const periodName = { day: 'Day', week: 'Week', month: 'Month' };
const canEnter = app => app.role !== 'client';                 // site engineers, project managers, admins
const canPlan = app => app.role === 'admin' || app.role === 'pm';

export async function render(app, route) {
  if (route === 'plan-entry') return canEnter(app) ? renderEntry(app) : renderOverview(app);
  if (route === 'plan-import') return canPlan(app) ? renderImport(app) : renderOverview(app);
  if (route === 'plan-edit') return canPlan(app) ? renderEdit(app) : renderOverview(app);
  const m = /^plan-(\d+)$/.exec(route);
  if (m) return renderActivity(app, Number(m[1]));
  return renderOverview(app);
}

function periodControls(d) {
  const isNow = d.range.from <= d.today && d.today <= d.range.to;
  return `<div class="seg" role="group" aria-label="Period">${['day', 'week', 'month'].map(p => `<button type="button" data-period="${p}" aria-pressed="${d.period === p}">${periodName[p]}</button>`).join('')}</div>
    <div class="row between"><button type="button" class="btn sm" data-shift="-1" aria-label="Previous ${d.period}">‹</button>
      <b class="num" style="text-align:center">${rangeLabel(d.period, d.range)}${isNow ? ' <span class="xs muted">(current)</span>' : ''}</b>
      <button type="button" class="btn sm" data-shift="1" aria-label="Next ${d.period}" ${d.range.to >= d.today ? 'disabled' : ''}>›</button></div>
    ${isNow ? '' : '<button type="button" class="btn sm ghost" data-act="now" style="align-self:center">Back to current</button>'}`;
}

function periodClick(app, t, d) {
  if (t.dataset.period) { st.period = t.dataset.period; app.refresh(); return true; }
  if (t.dataset.shift) {
    const k = Number(t.dataset.shift);
    st.date = st.period === 'day' ? addDays(d.date, k) : st.period === 'week' ? addDays(d.range.from, 7 * k) : addMonths(d.date, k);
    if (st.date > d.today) st.date = d.today;
    app.refresh(); return true;
  }
  if (t.dataset.act === 'now') { st.date = null; app.refresh(); return true; }
  return false;
}

const q = () => `period=${st.period}${st.date ? `&date=${st.date}` : ''}`;

async function renderOverview(app) {
  const d = await get(app.siteUrl(`/plan?${q()}`));
  const s = d.summary;
  const groups = new Map();
  d.activities.forEach(a => { if (!groups.has(a.grp)) groups.set(a.grp, []); groups.get(a.grp).push(a); });
  const row = a => {
    const ach = a.target > 0 ? Math.min(a.achieved / a.target * 100, 100) : (a.achieved > 0 ? 100 : 0);
    const cls = a.target > 0 ? (a.achieved >= a.target - 1e-9 ? '' : ach >= 75 ? 'warn' : 'bad') : '';
    return `<button type="button" class="li plan-li" data-go="plan-${a.id}"><span class="main">
      <span class="row between"><b>${esc(a.name)}</b>${chip(a.status)}</span>
      <span class="num">${a.target != null ? `Target ${fig(a.target)} · ` : ''}Done ${fig(a.achieved)} ${esc(a.unit)}${a.achievement_pct != null ? ` · <b>${pct(a.achievement_pct)}</b>` : ''}</span>
      <span class="bar" aria-hidden="true"><i class="${cls}" style="width:${ach.toFixed(0)}%"></i></span>
      <span class="xs muted num">${a.done_pct != null ? `${pct(a.done_pct)} complete (plan ${pct(a.planned_pct)})` : `${fig(a.done)} ${esc(a.unit)} done to date`} · ${fig(a.man_days)} man-days${a.output_per_man_day != null ? ` · ${fig(a.output_per_man_day)} ${esc(a.unit)}/man-day` : ''}</span>
    </span><span class="muted" aria-hidden="true">›</span></button>`;
  };
  const noEntry = d.period === 'day' && !s.entries && s.work_days ? `<p class="banner">No progress entered for ${dlabel(d.range.from, true)} yet.</p>` : '';
  app.view.innerHTML = `<section class="stack">
      <div class="row between"><h1>${canEnter(app) ? 'Plan &amp; progress' : 'Project progress'}</h1>${canEnter(app) ? '<button type="button" class="btn primary" data-go="plan-entry">+ Daily progress</button>' : ''}</div>
      ${app.role === 'client' ? `<p class="small muted">Work done against the agreed programme, updated daily by the site team.</p>` : ''}
      ${periodControls(d)}</section>
    ${noEntry}
    <section class="kpis">
      <div class="kpi ${s.with_target && s.met_target < s.with_target ? 'warn' : 'ok'}"><span class="v num">${s.met_target}/${s.with_target}</span><span class="t">activities met their ${d.period} target</span></div>
      <div class="kpi ${s.critical ? 'bad' : s.behind ? 'warn' : 'ok'}"><span class="v num">${s.behind}</span><span class="t">behind schedule${s.critical ? ` (${s.critical} critical)` : ''}</span></div>
      <div class="kpi ${s.overall_pct != null && s.overall_planned_pct != null && s.overall_pct + 2 < s.overall_planned_pct ? 'warn' : 'ok'}"><span class="v num">${pct(s.overall_pct)}</span><span class="t">overall complete vs ${pct(s.overall_planned_pct)} planned${s.weighting === 'value' ? ' (by value)' : ''}</span></div>
      <div class="kpi ok"><span class="v num">${fig(s.man_days, 1)}</span><span class="t">man-days deployed${s.value != null ? ` · work done ${inr(s.value)}` : ''}</span></div>
    </section>
    ${d.activities.length ? [...groups].map(([g, rows]) => `<section class="card"><h3>${esc(g || 'Activities')}</h3><div class="list">${rows.map(row).join('')}</div></section>`).join('')
      : `<section class="card"><h3>No activities in this ${d.period}</h3><p class="small muted">${canPlan(app) ? 'Add activities with planned quantity and dates, or import your plan from Excel.' : app.role === 'client' ? 'The site team has not shared a programme for this period yet.' : 'Ask your project manager to add the plan for this site.'}</p>
        ${canPlan(app) ? '<div class="btns"><button type="button" class="btn" data-go="plan-edit">Edit plan</button><button type="button" class="btn" data-go="plan-import">Import plan</button></div>' : ''}</section>`}
    ${s.trades.length ? `<section class="card"><h3>Manpower by trade</h3><div class="list">${s.trades.map(t => `<div class="li"><span class="main"><b>${esc(t.trade)}</b></span><span class="end num"><b>${fig(t.man_days, 1)}</b> <span class="xs muted">man-days</span></span></div>`).join('')}</div></section>` : ''}
    <div class="btns"><a class="btn" href="${app.siteUrl(`/plan/report.csv?${q()}`)}">Download ${d.period === 'day' ? 'daily' : d.period + 'ly'} report (CSV)</a>${canPlan(app) ? '<button type="button" class="btn" data-go="plan-edit">Edit plan</button><button type="button" class="btn" data-go="plan-import">Import plan</button>' : ''}</div>`;
  app.setHandlers({ click(e, t) { periodClick(app, t, d); } });
}

// ---------- chart: cumulative planned vs actual ----------
function chart(series, unit, today) {
  const W = 340, H = 190, L = 44, R = 64, T = 12, B = 26;
  const pts = series;
  if (pts.length < 2) return '';
  const top = Math.max(1, ...pts.map(p => Math.max(p.planned || 0, p.actual || 0)));
  const raw = top / 3, mag = 10 ** Math.floor(Math.log10(raw)), stepV = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v >= raw);
  const ymax = Math.ceil(top / stepV) * stepV;
  const x = i => L + (W - L - R) * i / (pts.length - 1), y = v => T + (H - T - B) * (1 - v / ymax);
  const path = k => { let s = '', on = false; pts.forEach((p, i) => { if (p[k] == null) { on = false; return; } s += `${on ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`; on = true; }); return s; };
  const lastIdx = k => { for (let i = pts.length - 1; i >= 0; i--) if (pts[i][k] != null) return i; return -1; };
  const ticks = Array.from({ length: Math.round(ymax / stepV) + 1 }, (_, i) => i * stepV).map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="ax">${fig(v, v < 10 ? 1 : 0)}</text>`).join('');
  const ti = pts.findIndex(p => p.day >= today);
  const lab = (k, cls, name) => { const i = lastIdx(k); if (i < 0) return ''; return `<circle cx="${x(i)}" cy="${y(pts[i][k])}" r="4" class="${cls}-dot"/><text x="${x(i) + 7}" y="${y(pts[i][k]) + (k === 'planned' ? -4 : 12)}" class="dl">${name} ${fig(pts[i][k], 1)}</text>`; };
  return `<div class="pchart" data-chart><div class="legend xs"><span><i class="sw actual"></i>Actual</span><span><i class="sw planned"></i>Planned (straight-line)</span><span class="muted">cumulative ${esc(unit)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative work done compared with plan">
      ${ticks}
      <text x="${L}" y="${H - 6}" class="ax">${dlabel(pts[0].day)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" class="ax">${dlabel(pts[pts.length - 1].day)}</text>
      ${ti > 0 && ti < pts.length - 1 ? `<line x1="${x(ti)}" x2="${x(ti)}" y1="${T}" y2="${H - B}" class="today"/><text x="${x(ti)}" y="${H - 6}" text-anchor="middle" class="ax">today</text>` : ''}
      <path d="${path('planned')}" class="ln planned"/><path d="${path('actual')}" class="ln actual"/>
      ${lab('planned', 'planned', 'Plan')}${lab('actual', 'actual', 'Done')}
      <line class="xhair" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" data-hit/>
    </svg><div class="tip" hidden></div></div>`;
}

function wireChart(series, unit) {
  const box = $('[data-chart]'); if (!box) return;
  const svg = box.querySelector('svg'), hit = box.querySelector('[data-hit]'), xh = box.querySelector('.xhair'), tip = box.querySelector('.tip');
  const W = 340, L = 44, R = 64;
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const sx = (ev.clientX - r.left) / r.width * W;
    const i = Math.max(0, Math.min(series.length - 1, Math.round((sx - L) / (W - L - R) * (series.length - 1))));
    const p = series[i], px = L + (W - L - R) * i / (series.length - 1);
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.innerHTML = `<b>${dlabel(p.day, true)}</b><br>Done: ${p.actual == null ? '–' : fig(p.actual)} ${esc(unit)}<br>Plan: ${p.planned == null ? '–' : fig(p.planned)} ${esc(unit)}`;
    const left = px / W * r.width; tip.style.left = Math.min(Math.max(left - 70, 0), r.width - 150) + 'px';
  };
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { xh.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}

async function renderActivity(app, id) {
  const d = await get(app.siteUrl(`/plan/activities/${id}?${q()}`));
  const a = d.activity, t = d.targets;
  const late = a.forecast_finish && a.forecast_finish !== 'done' && a.finish_day && a.forecast_finish > a.finish_day;
  const targetForm = (k, label) => !t ? '' : `<form class="stack" data-target="${k}" data-start="${t[k].from}" novalidate>
      <div class="field"><label for="tg-${k}">${label} (${dlabel(t[k].from)} – ${dlabel(t[k].to)}), ${esc(a.unit)}</label>
      <input id="tg-${k}" type="number" step="any" min="0" inputmode="decimal" value="${t[k].set ?? ''}" placeholder="${t[k].plan != null ? 'Plan: ' + fig(t[k].plan) : 'No plan'}">
      <span class="hint">${t[k].set != null ? 'Set by your team.' : 'Empty: the straight-line plan is used.'} ${t[k].plan != null ? `Plan gives ${fig(t[k].plan)} ${esc(a.unit)}.` : ''}</span></div>
      <div class="btns"><button type="submit" class="btn sm primary">Save ${k} target</button>${t[k].set != null ? `<button type="button" class="btn sm" data-clear="${k}">Use plan</button>` : ''}</div></form>`;
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="plan" style="align-self:flex-start">← Plan</button>
      <p class="label">${esc(a.grp || 'Activity')}${a.boq_ref ? ' · ' + esc(a.boq_ref) : ''}${a.dar_code ? ' · DAR ' + esc(a.dar_code) : ''}</p>
      <div class="row between"><h1>${esc(a.name)}</h1>${chip(a.status)}</div>
      <p class="small muted num">${a.planned_qty ? `Scope ${fig(a.planned_qty)} ${esc(a.unit)}` : 'No planned quantity'}${a.start_day ? ` · ${dlabel(a.start_day)} to ${a.finish_day ? dlabel(a.finish_day, true) : '?'}` : ''}${d.opening_qty ? ` · ${fig(d.opening_qty)} done before daily entries` : ''}</p></section>
    <section class="kpis">
      <div class="kpi ${a.status === 'critical' ? 'bad' : a.status === 'behind' ? 'warn' : 'ok'}"><span class="v num">${a.done_pct != null ? pct(a.done_pct) : fig(a.done)}</span><span class="t">${a.done_pct != null ? `complete · ${fig(a.done)} ${esc(a.unit)} (plan ${pct(a.planned_pct)})` : esc(a.unit) + ' done to date'}</span></div>
      <div class="kpi ${a.required_per_day != null && a.pace_per_day < a.required_per_day ? 'warn' : 'ok'}"><span class="v num">${fig(a.required_per_day)}</span><span class="t">${esc(a.unit)} per day needed to finish on time · recent pace ${fig(a.pace_per_day)}</span></div>
      <div class="kpi ${late ? 'bad' : 'ok'}"><span class="v num">${a.forecast_finish === 'done' ? 'Done' : a.forecast_finish ? dlabel(a.forecast_finish, true) : '–'}</span><span class="t">${a.forecast_finish === 'done' ? 'scope completed' : a.forecast_finish ? `forecast finish at recent pace${a.finish_day ? ` (plan ${dlabel(a.finish_day)})` : ''}` : 'forecast finish: no recent progress'}</span></div>
    </section>
    ${d.series.length > 1 ? `<section class="card"><h3>Progress against plan</h3>${chart(d.series, a.unit, d.today)}</section>` : ''}
    <section class="card stack">${periodControls(d)}
      <div class="row between"><span>Target</span><b class="num">${a.target != null ? `${fig(a.target)} ${esc(a.unit)}` : 'None'}${a.target_source === 'set' ? ' <span class="xs muted">(set)</span>' : a.target_source === 'plan' ? ' <span class="xs muted">(plan)</span>' : ''}</b></div>
      <div class="row between"><span>Achieved</span><b class="num">${fig(a.achieved)} ${esc(a.unit)}${a.achievement_pct != null ? ` · ${pct(a.achievement_pct)}` : ''}</b></div>
      <div class="row between"><span>Manpower</span><b class="num">${fig(a.man_days, 1)} man-days${a.output_per_man_day != null ? ` · ${fig(a.output_per_man_day)} ${esc(a.unit)}/man-day` : ''}</b></div>
      ${a.value != null ? `<div class="row between"><span>Value of work done</span><b class="num">${inr(a.value)}</b></div>` : ''}
      <h3>Manpower deployed</h3>
      ${a.manpower.length ? `<div class="list">${a.manpower.map(m => `<div class="li"><span class="main"><b>${esc(m.trade)}</b>${m.vendor ? `<span>${esc(m.vendor)}</span>` : ''}</span><span class="end num"><b>${fig(m.man_days, 1)}</b> <span class="xs muted">man-days</span></span></div>`).join('')}</div>` : '<p class="small muted">No manpower recorded in this period.</p>'}
      ${a.materials ? `<h3>Material used</h3>` : ''}
      ${!a.materials ? '' : a.materials.length ? `<div class="list">${a.materials.map(m => `<div class="li"><span class="main"><b>${esc(m.item)}</b><span class="num">${m.issued > 0 ? `Issued ${fig(m.issued)} ${esc(m.unit)}` : 'None issued in this period'}${m.theoretical != null ? ` · as per norm ${fig(m.theoretical)}` : ''}</span></span>
        ${m.variance_pct != null && m.issued > 0 ? `<span class="chip ${m.variance_pct > 3 ? 'bad' : m.variance_pct < -10 ? 'warn' : 'ok'}">${m.variance_pct > 0 ? '+' : ''}${fig(m.variance_pct, 1)}%</span>` : ''}</div>`).join('')}</div>
        <p class="xs muted">Issued: material the store issued to this activity in the period. As per norm: work achieved × material norm. The store often issues in batches, so compare over a month.</p>` : '<p class="small muted">No material norms or issues for this activity.</p>'}
    </section>
    ${canEnter(app) ? `<section class="card stack"><h3>Targets</h3>${targetForm('week', 'This week')}${targetForm('month', 'This month')}</section>` : ''}
    <section class="card"><div class="row between"><h3>Daily entries</h3>${canEnter(app) ? '<button type="button" class="btn sm primary" data-act="enter">+ Enter</button>' : ''}</div>
      ${d.entries.length ? `<div class="list">${d.entries.map((e, i) => canEnter(app)
        ? `<button type="button" class="li" ${i >= 10 ? 'hidden data-more' : ''} data-day="${e.day}"><span class="main"><b class="num">${dlabel(e.day, true)} · ${fig(e.qty)} ${esc(a.unit)}</b><span>${fig(e.man_days, 1)} man-days · ${esc(e.by_name)}${e.remarks ? ' · ' + esc(e.remarks) : ''}</span></span><span class="muted">Edit ›</span></button>`
        : `<div class="li" ${i >= 10 ? 'hidden data-more' : ''}><span class="main"><b class="num">${dlabel(e.day, true)} · ${fig(e.qty)} ${esc(a.unit)}</b><span>${fig(e.man_days, 1)} man-days on site</span></span></div>`).join('')}</div>${d.entries.length > 10 ? `<button type="button" class="btn sm" data-act="all-entries">Show all ${d.entries.length}</button>` : ''}` : '<p class="small muted">No daily progress entered yet.</p>'}
    </section>`;
  wireChart(d.series, a.unit);
  app.setHandlers({
    click(e, t2) {
      if (periodClick(app, t2, d)) return;
      if (t2.dataset.day) { st.entryDay = t2.dataset.day; st.focus = a.id; app.go('plan-entry'); }
      if (t2.dataset.act === 'all-entries') { $$('[data-more]').forEach(x => { x.hidden = false; }); t2.remove(); return; }
      if (t2.dataset.act === 'enter') { st.entryDay = null; st.focus = a.id; app.go('plan-entry'); }
      if (t2.dataset.clear) saveTarget(app, a.id, t2.dataset.clear, t[t2.dataset.clear].from, null);
    },
    submit(e, f) {
      if (!f.dataset.target) return;
      const v = f.querySelector('input').value.trim();
      if (v === '') return saveTarget(app, a.id, f.dataset.target, f.dataset.start, null);
      if (!(Number(v) >= 0)) { toast('Enter a target of 0 or more.', 'bad'); return; }
      saveTarget(app, a.id, f.dataset.target, f.dataset.start, Number(v));
    },
  });
}

async function saveTarget(app, activityId, period, start, qty) {
  try { await put(app.siteUrl('/plan/targets'), { activity_id: activityId, period, start_day: start, qty }); toast(qty == null ? 'Using the plan' : 'Target saved'); app.refresh(); }
  catch (err) { toast(err.message, 'bad'); }
}

// ---------- daily progress entry (DPR) ----------
async function renderEntry(app) {
  const d = await get(app.siteUrl(`/plan/entry${st.entryDay ? `?day=${st.entryDay}` : ''}`));
  const groups = [...new Set(d.activities.map(a => a.grp))];
  const gangOpts = `<option value="">Own staff / other</option>${d.gangs.map(g => `<option value="${g.id}">${esc(g.trade)} – ${esc(g.vendor)}${g.present ? ` (${g.present} present)` : ''}</option>`).join('')}`;
  const depRow = (r = {}) => `<div class="dep-row" data-dep>
      <select data-gang aria-label="Gang">${gangOpts.replace(`value="${r.gang_id || ''}"`, `value="${r.gang_id || ''}" selected`)}</select>
      <input data-trade type="text" placeholder="Trade, e.g. Masons" value="${esc(r.trade || '')}" ${r.gang_id ? 'hidden' : ''} aria-label="Trade">
      <input data-workers type="number" step="0.5" min="0" inputmode="decimal" value="${r.workers ?? ''}" aria-label="Workers" placeholder="Nos">
      <button type="button" class="btn sm ghost" data-act="del-dep" aria-label="Remove row">✕</button></div>`;
  const card = a => {
    const saved = !!a.progress;
    // Manpower rows: saved rows, or gangs assigned to this activity pre-filled with today's face-verified attendance.
    const rows = a.deployment.length ? a.deployment : a.suggested.filter(g => g.present).map(g => ({ gang_id: g.gang_id, trade: g.trade, workers: g.present }));
    return `<details class="card dpr" data-a="${a.id}" data-grp="${esc(a.grp)}" ${st.focus === a.id ? 'open' : ''}>
      <summary><span class="main"><b>${esc(a.name)}</b><span class="xs muted num">${a.grp ? esc(a.grp) + ' · ' : ''}${a.target != null ? `today's target ${fig(a.target)} ${esc(a.unit)}` : 'no target'} · done ${fig(a.done)}${a.planned_qty ? ' of ' + fig(a.planned_qty) : ''} ${esc(a.unit)}</span></span>
        <span class="chip ${saved ? 'ok' : 'neutral'}" data-state>${saved ? `${fig(a.progress.qty)} ${esc(a.unit)}` : 'Not entered'}</span></summary>
      <form class="stack" data-prog="${a.id}" novalidate>
        <div class="field"><label for="q-${a.id}">Work done on this day (${esc(a.unit)})</label><input id="q-${a.id}" data-qty type="number" step="any" min="0" inputmode="decimal" value="${saved ? a.progress.qty : ''}"></div>
        <div class="field"><span class="label-like">Manpower deployed (workers)</span>
          <div data-deps class="stack">${rows.map(depRow).join('')}</div>
          <button type="button" class="btn sm" data-act="add-dep" style="align-self:flex-start">+ Add trade</button>
          <span class="hint">${a.suggested.length ? 'Gangs assigned to this work are filled in from today\'s face check-ins. Change the numbers if they worked elsewhere part of the day.' : 'Add the gangs or own staff who worked on this. Half a day = 0.5.'}</span></div>
        <div class="field"><label for="r-${a.id}">Remarks</label><input id="r-${a.id}" data-rem type="text" maxlength="300" placeholder="Location done, hold-ups, rain…" value="${saved ? esc(a.progress.remarks || '') : ''}"></div>
        <p class="err" hidden></p>
        <button type="submit" class="btn primary">Save</button>
      </form></details>`;
  };
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="plan" style="align-self:flex-start">← Plan</button>
      <h1>Daily progress</h1>
      <div class="btns"><div class="field"><label for="e-day">Day</label><input id="e-day" type="date" value="${d.day}" max="${d.today}" ${d.min_day ? `min="${d.min_day}"` : ''}></div>
      ${groups.length > 1 ? `<div class="field"><label for="e-grp">Group</label><select id="e-grp"><option value="">All</option>${groups.map(g => `<option>${esc(g)}</option>`).join('')}</select></div>` : ''}</div>
      ${d.work_day ? '' : '<p class="banner">This is not a working day in the site calendar. You can still record work done.</p>'}
      ${d.min_day ? `<p class="xs muted">You can enter or correct the last 3 days. Older days: ask an admin.</p>` : ''}</section>
    ${d.activities.length ? d.activities.map(card).join('') : '<section class="card"><p class="small muted">No activities to report on this day. Activities appear here from a week before their planned start until they are complete.</p></section>'}`;
  st.focus = null;
  app.setHandlers({
    change(e, t) {
      if (t.id === 'e-day') { st.entryDay = t.value || null; app.refresh(); }
      if (t.id === 'e-grp') $$('details.dpr').forEach(x => { x.hidden = !!t.value && x.dataset.grp !== t.value; });
      if (t.matches('[data-gang]')) { const tr = t.parentElement.querySelector('[data-trade]'); tr.hidden = !!t.value; if (!t.value) tr.focus(); }
    },
    click(e, t) {
      if (t.dataset.act === 'add-dep') { t.previousElementSibling.insertAdjacentHTML('beforeend', depRow()); }
      if (t.dataset.act === 'del-dep') t.closest('[data-dep]').remove();
    },
    async submit(e, f) {
      if (!f.dataset.prog) return;
      const actId = Number(f.dataset.prog);
      const qv = f.querySelector('[data-qty]').value.trim();
      const qty = qv === '' ? 0 : Number(qv);
      if (!Number.isFinite(qty) || qty < 0) return showError(f, 'Enter the quantity done (0 or more).');
      const deployment = [];
      for (const r of $$('[data-dep]', f)) {
        const w = r.querySelector('[data-workers]').value.trim(); if (w === '') continue;
        const gang = r.querySelector('[data-gang]').value, trade = r.querySelector('[data-trade]').value.trim();
        if (!gang && !trade) return showError(f, 'Type the trade for each own-staff row.');
        if (!(Number(w) >= 0)) return showError(f, 'Workers must be a number.');
        deployment.push({ gang_id: gang ? Number(gang) : null, trade, workers: Number(w) });
      }
      const remarks = f.querySelector('[data-rem]').value.trim();
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      const a = d.activities.find(x => x.id === actId);
      try {
        const r = await sendOrQueue(app.siteUrl('/plan/progress'), { activity_id: actId, day: d.day, qty, remarks, deployment }, `Progress: ${a.name} ${d.day}`);
        const chipEl = f.closest('details').querySelector('[data-state]');
        chipEl.className = `chip ${r.queued ? 'warn' : 'ok'}`;
        chipEl.textContent = r.queued ? 'Waiting to send' : `${fig(qty)} ${a.unit}`;
        f.querySelector('.err').hidden = true;
        toast(r.queued ? 'No signal: saved on this phone, will send later' : 'Progress saved');
        f.closest('details').open = false;
      } catch (err) { showError(f, err.message); } finally { btn.disabled = false; }
    },
  });
}

// ---------- plan import (admin) ----------
const COLS = ['group', 'activity', 'unit', 'planned_qty', 'start', 'finish', 'rate', 'boq_ref', 'dar_code'];

function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; continue; }
    if (c === '"') quoted = true;
    else if (c === ',' ) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}

// Accepts 2026-12-31, 31-12-2026, 31/12/2026 and 31.12.2026.
function normDate(s) {
  s = String(s || '').trim(); if (!s) return '';
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s;
}

function renderImport(app) {
  let parsed = null;
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="plan" style="align-self:flex-start">← Plan</button>
      <h1>Import plan</h1>
      <p class="small muted">For the site selected at the top. Make the plan in Excel, then use <b>File → Save As → CSV</b>. One row per activity. Activities with the same group and name are updated; new ones are added; nothing is deleted.</p></section>
    <section class="card stack"><h3>Columns</h3>
      <p class="small"><b>group</b> (block/floor/stage) · <b>activity</b> (required) · <b>unit</b> (required) · <b>planned_qty</b> · <b>start</b> · <b>finish</b> (dates as 31-12-2026 or 2026-12-31) · <b>rate</b> (₹ per unit, optional) · <b>boq_ref</b> · <b>dar_code</b></p>
      <button type="button" class="btn" data-act="template">Download template</button></section>
    <section class="card stack"><div class="field"><label for="imp-file">Plan file (.csv)</label><input id="imp-file" type="file" accept=".csv,text/csv"></div>
      <div id="imp-preview"></div><p class="err" hidden></p>
      <button type="button" class="btn primary" data-act="import" disabled>Import</button></section>`;
  const box = $('#imp-preview'), errEl = app.view.querySelector('.err'), btn = app.view.querySelector('[data-act=import]');
  const fail = m => { errEl.textContent = m; errEl.hidden = false; };
  app.setHandlers({
    async change(e, t) {
      if (t.id !== 'imp-file' || !t.files[0]) return;
      errEl.hidden = true; parsed = null; btn.disabled = true; box.innerHTML = '';
      const rows = parseCsv(await t.files[0].text());
      if (rows.length < 2) return fail('The file has no rows under the header.');
      const head = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
      if (!head.includes('activity') || !head.includes('unit')) return fail('The first row must have column names, including "activity" and "unit". Use the template.');
      parsed = rows.slice(1).map(r => { const o = {}; head.forEach((h, i) => { if (COLS.includes(h)) o[h] = (r[i] || '').trim(); }); o.start = normDate(o.start); o.finish = normDate(o.finish); return o; });
      const groups = new Set(parsed.map(x => x.group || ''));
      box.innerHTML = `<p class="small"><b>${parsed.length}</b> activities in <b>${groups.size}</b> group${groups.size > 1 ? 's' : ''}. First rows:</p>
        <div class="list">${parsed.slice(0, 5).map(x => `<div class="li"><span class="main"><b>${esc(x.group ? x.group + ' · ' : '')}${esc(x.activity)}</b><span class="num">${esc(x.planned_qty || '0')} ${esc(x.unit)} · ${esc(x.start || '?')} to ${esc(x.finish || '?')}</span></span></div>`).join('')}</div>`;
      btn.disabled = false;
    },
    async click(e, t) {
      if (t.dataset.act === 'template') {
        const csv = '﻿' + [COLS.join(','), 'Tower B – 5th floor,RCC M25 slab,cum,270,01-12-2026,31-12-2026,8850,BOQ 4.2,5.1.3', 'Tower B – 5th floor,Brick work 230 mm,cum,180,15-12-2026,31-01-2027,,BOQ 6.1,6.1.2'].join('\r\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'plan-template.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
      if (t.dataset.act === 'import' && parsed) {
        btn.disabled = true; errEl.hidden = true;
        try { const r = await post(app.siteUrl('/plan/import'), { rows: parsed }); toast(`Plan imported: ${r.added} added, ${r.updated} updated`); app.go('plan'); }
        catch (err) {
          fail(err.message);
          if (err.data && err.data.rows) box.insertAdjacentHTML('beforeend', `<div class="list">${err.data.rows.map(x => `<div class="li"><span class="main"><b>Row ${x.row}</b><span>${esc(x.error)}</span></span></div>`).join('')}</div>`);
          btn.disabled = false;
        }
      }
    },
  });
}

// ---------- edit plan (project manager, admin) ----------
const EDIT_FIELDS = [
  ['grp', 'Group (block, floor or stage)', 'text', 'e.g. Tower B – 5th floor'],
  ['name', 'Activity', 'text', 'e.g. RCC M25 slab'],
  ['unit', 'Unit', 'text', 'cum, sqm, MT, rmt…'],
  ['planned_qty', 'Planned quantity (total scope)', 'number', ''],
  ['start_day', 'Planned start', 'date', ''],
  ['finish_day', 'Planned finish', 'date', ''],
  ['rate', 'Rate ₹ per unit (optional)', 'number', 'Used for value of work done and to weight overall progress.'],
  ['boq_ref', 'BOQ reference', 'text', ''],
  ['dar_code', 'DAR item code (optional)', 'text', ''],
  ['opening_qty', 'Work done before daily entries began', 'number', 'Daily entries are added to this.'],
  ['seq', 'Order in list', 'number', ''],
];

async function renderEdit(app) {
  const d = await get(app.siteUrl('/plan/activities'));
  const groups = new Map();
  d.rows.forEach(r => { const g = r.active ? r.grp || 'Activities' : 'Inactive'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm ghost" data-go="plan" style="align-self:flex-start">← Plan</button>
      <div class="row between"><h1>Edit plan</h1><button type="button" class="btn primary" data-act="add">+ Activity</button></div>
      <p class="small muted">For the site selected at the top. Changing quantities or dates re-plans the targets from the straight-line plan; targets you set for a week or month stay. Material norms are set by the admin in Setup.</p>
      <button type="button" class="btn" data-go="plan-import" style="align-self:flex-start">Import from Excel (CSV)</button></section>
    ${d.rows.length ? [...groups].map(([g, rows]) => `<section class="card"><h3>${esc(g)}</h3><div class="list">${rows.map(r => `<button type="button" class="li" data-edit="${r.id}"><span class="main"><b>${esc(r.name)}</b>
      <span class="num">${r.planned_qty ? `${fig(r.planned_qty)} ${esc(r.unit)}` : 'No quantity'} · ${r.start_day ? `${dlabel(r.start_day)} – ${r.finish_day ? dlabel(r.finish_day, true) : '?'}` : 'no dates'} · done ${fig(r.done_qty)}</span></span><span class="muted">Edit ›</span></button>`).join('')}</div></section>`).join('')
      : '<section class="card"><p class="small muted">No activities yet. Add them one by one, or import the programme from Excel.</p></section>'}`;
  const form = r => {
    openSheet(`<h2>${r ? 'Edit activity' : 'Add activity'}</h2><form id="f-act" class="stack" novalidate>
      ${EDIT_FIELDS.map(([k, label, type, hint]) => `<div class="field"><label for="pa-${k}">${label}</label><input id="pa-${k}" data-k="${k}" type="${type}" ${type === 'number' ? 'step="any" min="0" inputmode="decimal"' : ''} value="${esc(r ? (r[k] ?? '') : (k === 'grp' && d.rows.length ? d.rows[d.rows.length - 1].grp : ''))}">${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`).join('')}
      ${r ? `<label class="check"><input type="checkbox" data-k="active" ${r.active ? 'checked' : ''}><span>Active (untick to remove from the plan; its history is kept)</span></label>` : ''}
      <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
    $('#f-act').dataset.id = r ? r.id : '';
  };
  app.setHandlers({
    click(e, t) {
      if (t.dataset.act === 'add') form(null);
      if (t.dataset.edit) form(d.rows.find(x => x.id === Number(t.dataset.edit)));
    },
    async submit(e, f) {
      if (f.id !== 'f-act') return;
      const body = {};
      $$('[data-k]', f).forEach(x => { body[x.dataset.k] = x.type === 'checkbox' ? x.checked : x.value.trim(); });
      if (!body.name || !body.unit) return showError(f, 'Activity and unit are required.');
      if (body.start_day && body.finish_day && body.finish_day < body.start_day) return showError(f, 'Finish date is before the start date.');
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        if (f.dataset.id) await put(app.siteUrl(`/plan/activities/${f.dataset.id}`), body); else await post(app.siteUrl('/plan/activities'), body);
        closeSheet(); toast('Plan saved'); app.refresh();
      } catch (err) { showError(f, err.message); } finally { btn.disabled = false; }
    },
  });
}
