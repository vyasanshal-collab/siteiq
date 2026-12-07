import { get } from '../api.js';
import { esc, inr, qty, fmtDay } from '../ui.js';
import { openReceive, openIssue, materialHandlers } from './material.js';
import { renderSupplier } from './labour.js';

export async function render(app) {
  if (app.role === 'supplier') return renderSupplier(app);
  const d = await get(app.siteUrl('/dashboard'));
  const stale = d._offline ? `<p class="banner">Offline: showing figures saved at ${new Date(d._cachedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.</p>` : '';
  const hello = `<div class="row between"><h1>Good ${new Date().getHours() < 12 ? 'morning' : 'afternoon'}</h1></div>`;

  if (app.role === 'store') {
    app.view.innerHTML = `${hello}${stale}
      <section class="kpis">
        <button type="button" class="kpi ${d.low_stock.length ? 'warn' : 'ok'}" data-go="material"><span class="v">${d.low_stock.length}</span><span class="t">items below minimum stock</span></button>
        <button type="button" class="kpi ok" data-go="material-log"><span class="v">${d.my_entries_today}</span><span class="t">entries you made today</span></button>
      </section>
      <div class="btns"><button type="button" class="btn primary" data-act="receive">+ Receive (GRN)</button><button type="button" class="btn" data-act="issue">Issue to work</button></div>
      <section class="card"><div class="row between"><h2>Stock to watch</h2><span class="chip ${d.low_stock.length ? 'warn' : 'ok'}">${d.low_stock.length} below minimum</span></div>
        <div class="list">${d.low_stock.length ? d.low_stock.map(i => `<div class="li"><span class="main"><b>${esc(i.item)}</b><span>Minimum ${qty(i.min_qty, i.unit)} ${esc(i.unit)}</span></span><span class="end"><b>${qty(i.stock, i.unit)}</b><br><span class="xs muted">${esc(i.unit)} available</span></span></div>`).join('') : '<p class="small muted">All items are above minimum stock.</p>'}</div></section>`;
    app.setHandlers(materialHandlers(app, { receive: () => openReceive(app), issue: () => openIssue(app) }));
    return;
  }

  const k = d.kpis;
  // Project managers and admins: all assigned sites, and whether each site's engineers entered today's progress.
  let team = '';
  if (app.role === 'pm' || app.role === 'admin') {
    try {
      const pf = await get('/api/plan/portfolio');
      const pct = n => (n == null ? '–' : Math.round(n) + '%');
      if (pf.sites.length) team = `<section class="card"><div class="row between"><h2>My sites</h2><span class="xs muted">today</span></div><div class="list">${pf.sites.map(s => {
        const entry = !s.work_day ? '<span class="chip neutral">Holiday</span>' : s.entered_today ? `<span class="chip ok">DPR in</span>` : s.running ? '<span class="chip warn">DPR due</span>' : '<span class="chip neutral">No work running</span>';
        return `<button type="button" class="li" data-site="${s.id}"><span class="main"><b>${esc(s.name)}</b>
          <span class="num blk">${pct(s.overall_pct)} done vs ${pct(s.overall_planned_pct)} planned${s.behind ? ` · ${s.behind} behind${s.critical ? ` (${s.critical} critical)` : ''}` : ''}</span>
          <span class="xs muted blk">${s.entered_today ? `Entered by ${esc(s.entered_by.join(', '))}` : s.last_entry ? `Last entry ${fmtDay(s.last_entry.day, pf.today)} by ${esc(s.last_entry.by)}` : 'No entries yet'}${s.engineers.length ? ` · Engineers: ${esc(s.engineers.join(', '))}` : ' · No engineer assigned'}</span></span>${entry}</button>`;
      }).join('')}</div></section>`;
    } catch (_) { team = ''; }
  }
  app.view.innerHTML = `${hello}${stale}${team}
    <section class="kpis">
      <button type="button" class="kpi ${k.material_over ? 'bad' : 'ok'}" data-go="material-recon"><span class="v">${k.material_over}</span><span class="t">materials used over the norm</span></button>
      <button type="button" class="kpi ${k.present < k.planned ? 'warn' : 'ok'}" data-go="labour"><span class="v num">${k.present}/${k.planned}</span><span class="t">workers present by face check-in vs planned</span></button>
      <button type="button" class="kpi ${k.plan_behind ? 'warn' : 'ok'}" data-go="plan"><span class="v num">${k.plan_behind}/${k.plan_running}</span><span class="t">running activities behind plan</span></button>
      <button type="button" class="kpi ${k.at_risk > 0 ? 'bad' : 'ok'}" data-go="bills"><span class="v num">${inr(k.at_risk)}</span><span class="t">at risk in ${k.bills_to_check} bills to check</span></button>
      <button type="button" class="kpi ${k.pending_expenses ? 'warn' : 'ok'}" data-go="expenses"><span class="v num">${inr(k.pending_amount)}</span><span class="t">${k.pending_expenses} expenses awaiting approval</span></button>
    </section>
    <section class="card"><div class="row between"><h2>Needs attention</h2><span class="chip ${d.alerts.length ? 'bad' : 'ok'}">${d.alerts.length}</span></div>
      <div class="list">${d.alerts.length ? d.alerts.map(a => `<button type="button" class="li" data-go="${esc(a.link)}"><span class="chip ${a.sev}">${a.sev === 'bad' ? 'Act' : 'Check'}</span><span class="main"><b>${esc(a.text)}</b><span>${esc(a.sub)}</span></span><span class="muted" aria-hidden="true">›</span></button>`).join('') : '<p class="small muted">Nothing needs attention. All figures are within limits.</p>'}</div>
    </section>`;
  app.setHandlers({ click(e, t) { if (t.dataset.site) { app.switchSite(t.dataset.site); app.go('plan'); } } });
}
