import { get, post, sendOrQueue } from '../api.js';
import { $, esc, inr, qty, fmtDay, toast, openSheet, closeSheet, showError, fileToJpeg, opts } from '../ui.js';

const STATUS = { to_check: ['warn', 'To check'], approved: ['ok', 'Approved'], on_hold: ['neutral', 'On hold'], rejected: ['bad', 'Rejected'] };

async function renderExpenses(app) {
  const d = await get(app.siteUrl('/expenses?days=30'));
  const by = {};
  d.expenses.forEach(e => (by[e.day] = by[e.day] || []).push(e));
  app.view.innerHTML = `<section class="stack"><div class="row between"><h1>Site expenses</h1><button type="button" class="btn primary" data-act="add-exp">+ Add</button></div>
    <p class="small muted">Up to ${inr(d.auto_limit)} is approved automatically. Above that, the admin approves.</p></section>
    ${Object.keys(by).length ? Object.keys(by).map(day => `<section class="card"><div class="row between"><h3>${fmtDay(day, app.today)}</h3><span class="num small">${inr(by[day].reduce((t, e) => t + e.amount, 0))}</span></div><div class="list">
      ${by[day].map(e => `<div class="li"><span class="main"><b>${esc(e.description)}</b><span>${esc(e.category)} · ${esc(e.by_name)}${e.photo_id ? ' · ' : ''}</span>${e.photo_id ? `<button type="button" class="btn sm ghost" data-photo="${esc(e.photo_id)}">Bill photo</button>` : ''}</span>
        <span class="end"><b class="num">${inr(e.amount)}</b><br><span class="chip ${e.status === 'approved' ? 'ok' : e.status === 'rejected' ? 'bad' : 'warn'}">${e.status[0].toUpperCase() + e.status.slice(1)}</span></span>
        ${e.status === 'pending' && app.role === 'admin' ? `<div class="btns" style="width:100%"><button type="button" class="btn" data-exp="approved:${e.id}">Approve</button><button type="button" class="btn danger" data-exp="rejected:${e.id}">Reject</button></div>` : ''}</div>`).join('')}
      </div></section>`).join('') : '<section class="card"><p class="small muted">No expenses in the last 30 days.</p></section>'}`;
  app.setHandlers({
    async click(e, t) {
      if (t.dataset.act === 'add-exp') {
        openSheet(`<h2>Add site expense</h2><form id="f-exp" class="stack" novalidate>
          <div class="field"><label for="x-cat">Category</label><select id="x-cat">${d.categories.map(c => `<option>${esc(c)}</option>`).join('')}</select></div>
          <div class="field"><label for="x-desc">What was it for?</label><input id="x-desc" maxlength="120" placeholder="e.g. PVC pipes for curing"></div>
          <div class="field"><label for="x-amt">Amount (₹)</label><input id="x-amt" type="number" inputmode="numeric" min="0"></div>
          <div class="field"><label for="x-photo">Photo of bill</label><input id="x-photo" type="file" accept="image/*" capture="environment"></div>
          <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save expense</button></div></form>`);
      }
      if (t.dataset.exp) {
        const [decision, id] = t.dataset.exp.split(':');
        try { await post(`/api/expenses/${id}/decision`, { decision }); toast(`Expense ${decision}`); app.refresh(); } catch (err) { toast(err.message, 'bad'); }
      }
      if (t.dataset.photo) openSheet(`<h2>Bill photo</h2><img src="/api/photos/${encodeURIComponent(t.dataset.photo)}" alt="Bill photo" style="width:100%;border-radius:10px"><button type="button" class="btn" data-close>Close</button>`);
    },
    async submit(e, f) {
      if (f.id !== 'f-exp') return;
      const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const amount = Math.round(Number($('#x-amt').value));
        const description = $('#x-desc').value.trim();
        if (!description) return showError(f, 'Say what the expense was for.');
        if (!(amount > 0)) return showError(f, 'Enter the amount in rupees.');
        const r = await sendOrQueue(app.siteUrl('/expenses'), { category: $('#x-cat').value, description, amount, photo: await fileToJpeg($('#x-photo')) }, `Expense: ${inr(amount)} ${description}`);
        closeSheet();
        toast(r.queued ? 'No signal: expense saved on this phone, will send automatically.' : r.data.status === 'approved' ? `${inr(amount)} saved and approved` : `${inr(amount)} sent for approval`);
        app.refresh();
      } catch (err) { showError(f, err.message); } finally { btn.disabled = false; }
    },
  });
}

async function renderBills(app) {
  const d = await get(app.siteUrl('/bills'));
  app.view.innerHTML = `<section class="stack"><div class="row between"><h1>Vendor bills</h1>${app.role === 'admin' ? '<button type="button" class="btn primary" data-act="add-bill">+ Enter bill</button>' : ''}</div>
    <p class="small muted">Each bill is matched with its purchase order and the material actually received. Quantity already paid on earlier bills is not paid again.</p></section>
    <section class="card"><div class="list">${d.bills.length ? d.bills.map(b => {
      const [c, label] = STATUS[b.status];
      return `<button type="button" class="li" data-go="bill-${b.id}"><span class="main"><b>${esc(b.vendor)}</b><span>${esc(b.invoice_no)} · ${esc(b.po_no)}${b.invoice_date ? ' · ' + fmtDay(b.invoice_date, app.today) : ''}</span></span>
        <span class="end"><b class="num">${inr(b.billed)}</b><br>${b.status === 'to_check' ? (b.matched ? '<span class="chip ok">Matched</span>' : `<span class="chip bad">${inr(b.at_risk)} at risk</span>`) : `<span class="chip ${c}">${label}</span>`}</span></button>`;
    }).join('') : '<p class="small muted">No bills entered yet.</p>'}</div></section>`;
  app.setHandlers({
    async click(e, t) {
      if (t.dataset.act === 'add-bill') {
        const f = await get(app.siteUrl('/material-forms'));
        openSheet(`<h2>Enter vendor bill</h2><form id="f-bill" class="stack" novalidate>
          <div class="field"><label for="b-po">Purchase order</label><select id="b-po">${opts(f.pos, '', p => `${p.po_no} · ${p.vendor}`)}</select></div>
          <div class="btns"><div class="field"><label for="b-inv">Invoice number</label><input id="b-inv" maxlength="40"></div><div class="field"><label for="b-date">Invoice date</label><input id="b-date" type="date" value="${app.today}"></div></div>
          <div id="b-lines" class="stack"></div>
          <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save and match</button></div></form>`);
        const fill = () => {
          const po = f.pos.find(p => String(p.id) === $('#b-po').value);
          $('#b-lines').innerHTML = po ? po.lines.map(l => `<div class="card" data-line="${l.item_id}"><b>${esc(l.item)}</b><div class="btns">
            <div class="field"><label>Billed quantity (${esc(l.unit)})</label><input type="number" step="any" min="0" data-q></div>
            <div class="field"><label>Billed rate (₹)</label><input type="number" step="any" min="0" data-r value="${l.rate}"></div></div><span class="hint xs muted">PO ${qty(l.ordered, l.unit)} @ ${inr(l.rate)} · received ${qty(l.received, l.unit)}. Leave quantity empty if not on this bill.</span></div>`).join('') : '';
        };
        fill();
        app.handlers.change = (ev, tt) => { if (tt.id === 'b-po') fill(); };
      }
    },
    async submit(e, f) {
      if (f.id !== 'f-bill') return;
      const lines = [...f.querySelectorAll('[data-line]')].map(c => ({ item_id: Number(c.dataset.line), qty: c.querySelector('[data-q]').value, rate: c.querySelector('[data-r]').value })).filter(l => Number(l.qty) > 0);
      if (!lines.length) return showError(f, 'Enter the billed quantity for at least one material.');
      try {
        const r = await post(app.siteUrl('/bills'), { po_id: Number($('#b-po').value), invoice_no: $('#b-inv').value.trim(), invoice_date: $('#b-date').value, lines: lines.map(l => ({ ...l, qty: Number(l.qty), rate: Number(l.rate) })) });
        closeSheet(); toast('Bill saved and matched'); app.go(`bill-${r.id}`);
      } catch (err) { showError(f, err.message); }
    },
  });
}

async function renderBill(app, id) {
  const b = await get(`/api/bills/${id}`);
  const [c, label] = STATUS[b.status];
  app.view.innerHTML = `<section class="stack"><button type="button" class="btn sm" data-go="bills" style="align-self:flex-start">‹ All bills</button>
    <h1>${esc(b.vendor)}</h1><p class="small muted">Invoice ${esc(b.invoice_no)} · ${esc(b.po_no)}${b.invoice_date ? ' · ' + fmtDay(b.invoice_date, app.today) : ''}</p></section>
    <section class="card"><div class="row between"><span class="label">Three-way match</span>${b.matched ? '<span class="chip ok">Bill matches PO and GRN</span>' : '<span class="chip bad">Mismatch found</span>'}</div>
    ${b.lines.map(l => `<div class="stack" style="border-top:1px solid var(--line);padding-top:10px"><b>${esc(l.item)}</b>
      <div class="scroll-x"><table class="tbl"><thead><tr><th></th><th>PO</th><th>Received</th><th>Paid before</th><th>Billed</th></tr></thead><tbody>
      <tr><td>Qty (${esc(l.unit)})</td><td>${qty(l.po_qty, l.unit)}</td><td>${qty(l.received, l.unit)}</td><td>${qty(l.billed_before, l.unit)}</td><td style="${l.bill_qty > l.available + 1e-9 ? 'color:var(--bad);font-weight:700' : ''}">${qty(l.bill_qty, l.unit)}</td></tr>
      <tr><td>Rate</td><td>${inr(l.po_rate)}</td><td>–</td><td>–</td><td style="${Math.abs(l.bill_rate - l.po_rate) > 1e-9 ? 'color:var(--bad);font-weight:700' : ''}">${inr(l.bill_rate)}</td></tr></tbody></table></div>
      ${l.issues.length ? l.issues.map(t => `<p class="err">${esc(t)}</p>`).join('') : '<p class="small" style="color:var(--ok);font-weight:600">Quantity and rate match</p>'}</div>`).join('')}
    </section>
    <section class="card"><div class="row between"><span>Billed</span><b class="num">${inr(b.billed)}</b></div>
      <div class="row between"><span>Payable as per PO and GRN</span><b class="num">${inr(b.payable)}</b></div>
      <div class="row between"><span>Difference</span><b class="num" style="color:${b.at_risk > 0 ? 'var(--bad)' : 'var(--ok)'}">${inr(b.at_risk)}</b></div>
      ${(b.status === 'to_check' || b.status === 'on_hold') && app.role === 'admin' ? `
        <div class="field"><label for="bd-note">Note (optional)</label><input id="bd-note" maxlength="200" placeholder="e.g. Debit note for 20 bags short"></div>
        <div class="btns"><button type="button" class="btn primary" data-dec="approve">Approve ${inr(b.payable)}</button><button type="button" class="btn" data-dec="hold">Put on hold</button></div>
        <button type="button" class="btn danger" data-dec="reject">Reject bill</button>
        ${b.matched ? '' : '<p class="xs muted">Approving pays only the matched amount. Raise a debit note for the difference.</p>'}`
      : `<span class="chip ${c}" style="align-self:flex-start">${label}${b.approved_amount != null ? ' · ' + inr(b.approved_amount) : ''}</span>${b.note ? `<p class="small muted">${esc(b.note)}</p>` : ''}${app.role !== 'admin' && b.status === 'to_check' ? '<p class="xs muted">Only the admin can approve bills.</p>' : ''}`}
    </section>`;
  app.setHandlers({
    async click(e, t) {
      if (!t.dataset.dec) return;
      try { const r = await post(`/api/bills/${b.id}/decision`, { decision: t.dataset.dec, note: ($('#bd-note') || {}).value || '' }); toast(t.dataset.dec === 'approve' ? `Approved ${inr(r.approved_amount)} for payment` : 'Bill updated'); app.refresh(); }
      catch (err) { toast(err.message, 'bad'); }
    },
  });
}

export async function render(app, route) {
  if (route === 'expenses') return renderExpenses(app);
  if (route.startsWith('bill-')) return renderBill(app, Number(route.slice(5)));
  return renderBills(app);
}
