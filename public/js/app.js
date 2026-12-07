import { get, post, onOutboxChange, outboxCount, outboxList, outboxRemove, flushOutbox } from './api.js';
import { $, esc, toast, openSheet, closeSheet, showError } from './ui.js';
import * as home from './views/home.js';
import * as material from './views/material.js';
import * as labour from './views/labour.js';
import * as money from './views/money.js';
import * as setup from './views/setup.js';
import * as rates from './views/rates.js';
import * as plan from './views/plan.js';

const ICON = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  material: '<path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 12l9 4 9-4"/><path d="M3 17l9 4 9-4"/>',
  labour: '<path d="M4 14a8 8 0 0 1 16 0"/><path d="M2 14h20v3H2z"/><path d="M10 6V4h4v2"/>',
  expenses: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/><path d="M16 15h2"/>',
  bills: '<path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6"/><path d="M9 13h7M9 17h5"/>',
  plan: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="M7 13h4M7 17h7"/>',
  rates: '<path d="M4 4h16v16H4z"/><path d="M4 9h16M9 9v11"/><path d="M12 13h5M12 16h4"/>',
  setup: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
};

// Tabs per role. Screens a role cannot use are not offered, and the server refuses them anyway.
const TABS = {
  admin: [['home', 'Home'], ['plan', 'Plan'], ['material', 'Material'], ['labour', 'Labour'], ['expenses', 'Expenses'], ['bills', 'Bills'], ['rates', 'Rates']],
  pm: [['home', 'Home'], ['plan', 'Plan'], ['material', 'Material'], ['labour', 'Labour'], ['expenses', 'Expenses'], ['bills', 'Bills'], ['rates', 'Rates']],
  client: [['plan', 'Progress']],
  engineer: [['home', 'Home'], ['plan', 'Plan'], ['material', 'Material'], ['labour', 'Labour'], ['expenses', 'Expenses'], ['bills', 'Bills'], ['rates', 'Rates']],
  store: [['home', 'Home'], ['material', 'Material']],
  supplier: [['home', 'Attendance']],
};
const ROUTES = { home, material, labour, expenses: money, bills: money, setup, rates, plan };
// Screens reached from the ☰ menu instead of a tab.
const MENU_ROUTES = { admin: ['setup'] };
// Where each role lands. Clients see only project progress.
const START = { client: 'plan' };

export const app = {
  me: null, sites: [], siteId: null, today: null, route: 'home', handlers: {},
  view: null,
  get role() { return this.me && this.me.role; },
  siteUrl(path) { return `/api/sites/${this.siteId}${path}`; },
  go(route) { if (location.hash !== '#' + route) location.hash = route; else render(); },
  refresh() { render(); },
  setHandlers(h) { this.handlers = h || {}; },
  switchSite(id) {
    this.siteId = Number(id);
    try { localStorage.setItem('siteiq-site', String(this.siteId)); } catch (_) {}
    $('#siteSel').value = String(this.siteId);
  },
  async reloadSites() {
    const me = await get('/api/me');
    app.sites = me.sites;
    if (!app.sites.some(s => s.id === app.siteId)) app.siteId = app.sites[0] ? app.sites[0].id : null;
    buildShell();
  },
};
window.siteiqApp = app;

function allowed(route) {
  const top = route.split('-')[0];
  return (TABS[app.role] || []).some(([k]) => k === top) || (MENU_ROUTES[app.role] || []).includes(top) || (top === 'bill' && TABS[app.role].some(([k]) => k === 'bills'));
}

async function render() {
  const route = (location.hash || '#home').slice(1) || 'home';
  app.route = allowed(route) ? route : (START[app.role] || 'home');
  const top = app.route.split('-')[0];
  document.querySelectorAll('#tabsIn button').forEach(b => {
    if (b.dataset.go === top || (top === 'bill' && b.dataset.go === 'bills')) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const mod = ROUTES[top === 'bill' ? 'bills' : top] || home;
  app.view = $('#view');
  app.setHandlers({});
  try {
    if (!app.siteId && top !== 'setup' && top !== 'rates') { app.view.innerHTML = noSiteHtml(); return; }
    await mod.render(app, app.route);
  } catch (e) {
    app.view.innerHTML = `<section class="card"><h2>Could not load this screen</h2><p class="small muted">${esc(e.message)}</p><button class="btn" type="button" data-go="${esc(app.route)}">Try again</button></section>`;
  }
  window.scrollTo(0, 0);
}

function noSiteHtml() {
  return app.role === 'admin'
    ? `<section class="card"><h2>Welcome</h2><p class="small muted">Start by adding your first site, then materials, people and purchase orders.</p><button class="btn primary" type="button" data-go="setup">Open Setup</button></section>`
    : `<section class="card"><h2>No site assigned</h2><p class="small muted">Ask your admin to add you to a site.</p></section>`;
}

function buildShell() {
  $('#tabsIn').innerHTML = TABS[app.role].map(([k, label]) => `<button type="button" data-go="${k}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${ICON[k === 'home' && app.role === 'supplier' ? 'labour' : k]}</svg>${label}</button>`).join('');
  $('#siteSel').innerHTML = app.sites.map(s => `<option value="${s.id}" ${s.id === app.siteId ? 'selected' : ''}>${esc(s.name)}</option>`).join('') || '<option>No site</option>';
  const roleName = { admin: 'Admin', pm: 'Project manager', engineer: 'Site engineer', store: 'Storekeeper', supplier: 'Labour supplier', client: 'Client' }[app.role];
  $('#tabs').hidden = TABS[app.role].length < 2;
  $('#whoami').textContent = `${app.me.name} · ${roleName}${app.me.vendor_name ? ' · ' + app.me.vendor_name : ''}`;
}

async function start() {
  try {
    const me = await get('/api/me');
    app.me = me.user; app.sites = me.sites; app.today = me.today;
    if (me.demo && !document.getElementById('demoBar')) $('#shell').insertAdjacentHTML('afterbegin', '<p id="demoBar" class="banner">Demo server: face matching is simulated (any face is accepted) and data may reset. Use the live server for real attendance.</p>');
    let saved = null; try { saved = Number(localStorage.getItem('siteiq-site')); } catch (_) {}
    app.siteId = (app.sites.find(s => s.id === saved) || app.sites[0] || {}).id || null;
    $('#login').hidden = true; $('#shell').hidden = false; $('#tabs').hidden = false;
    buildShell();
    updateSync(await outboxCount());
    flushOutbox();
    render();
  } catch (e) {
    if (e.code === 'offline' && app.me) return;
    showLogin();
  }
}

function showLogin() {
  $('#shell').hidden = true; $('#tabs').hidden = true; $('#login').hidden = false;
  setTimeout(() => $('#lg-mobile').focus(), 50);
}

function updateSync(n) {
  const b = $('#syncBtn');
  b.classList.toggle('pending', n > 0);
  b.classList.toggle('offline', !navigator.onLine);
  $('#syncTxt').textContent = !navigator.onLine ? (n ? `Offline · ${n} waiting` : 'Offline') : (n ? `${n} to send` : 'Online');
  const bar = $('#offlineBar');
  bar.hidden = navigator.onLine;
  bar.textContent = 'No internet. You can keep recording receipts, issues, expenses and face check-ins; they are kept on this phone and sent when the signal returns.';
}
onOutboxChange(updateSync);
window.addEventListener('online', async () => updateSync(await outboxCount()));
window.addEventListener('offline', async () => updateSync(await outboxCount()));

async function showOutbox() {
  const items = await outboxList();
  openSheet(`<h2>Waiting to send</h2>
    ${items.length ? `<div class="list">${items.map(it => `<div class="li"><span class="main"><b>${esc(it.label || 'Entry')}</b><span>${new Date(it.created).toLocaleString('en-IN')}</span>${it.error ? `<span class="err" style="display:block">Not accepted: ${esc(it.error)}</span>` : ''}</span>
      ${it.error ? `<button type="button" class="btn sm danger" data-drop="${esc(it.client_id)}">Discard</button>` : ''}</div>`).join('')}</div>` : '<p class="small muted">Nothing waiting. Everything is sent.</p>'}
    <div class="btns"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" data-act="flush">Send now</button></div>`);
}

function showMenu() {
  openSheet(`<h2>${esc(app.me.name)}</h2><div class="menu">
    ${app.role === 'admin' ? '<button type="button" class="btn block" data-go="setup">Setup (sites, people, materials, plan)</button>' : ''}
    <button type="button" class="btn block" data-act="pin">Change my PIN</button>
    <button type="button" class="btn block" data-act="outbox">Entries waiting to send</button>
    <button type="button" class="btn block danger" data-act="logout">Log out</button>
    <button type="button" class="btn block" data-close>Close</button></div>`);
}

function showPin() {
  openSheet(`<h2>Change PIN</h2><form id="f-pin" class="stack" novalidate>
    <div class="field"><label for="p-cur">Current PIN</label><input id="p-cur" type="password" inputmode="numeric" maxlength="6"></div>
    <div class="field"><label for="p-new">New 6-digit PIN</label><input id="p-new" type="password" inputmode="numeric" maxlength="6"></div>
    <p class="err" hidden></p><div class="btns"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
}

// ---------- global events ----------
document.addEventListener('click', async e => {
  const t = e.target.closest('button, a[data-go]');
  if (!t) return;
  if (t.dataset.go) { e.preventDefault(); if (!$('#sheet').hidden) closeSheet(); app.go(t.dataset.go); return; }
  if (t.hasAttribute('data-close')) { closeSheet(); return; }
  if (t.id === 'syncBtn') { showOutbox(); return; }
  if (t.id === 'menuBtn') { showMenu(); return; }
  if (t.dataset.act === 'outbox') { showOutbox(); return; }
  if (t.dataset.act === 'pin') { showPin(); return; }
  if (t.dataset.act === 'flush') {
    const r = await flushOutbox(); closeSheet();
    toast(navigator.onLine ? `Sent ${r.sent}${r.failed ? `, ${r.failed} not accepted` : ''}` : 'Still offline. Entries will send when the signal returns.');
    if (r.sent) render(); return;
  }
  if (t.dataset.drop) { await outboxRemove(t.dataset.drop); showOutbox(); return; }
  if (t.dataset.act === 'logout') { try { await post('/api/logout'); } catch (_) {} closeSheet(); app.me = null; showLogin(); return; }
  if (app.handlers.click) app.handlers.click(e, t);
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'loginForm') {
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try { await post('/api/login', { mobile: $('#lg-mobile').value.trim(), pin: $('#lg-pin').value.trim() }); $('#lg-pin').value = ''; await start(); }
    catch (err) { showError(f, err.code === 'offline' ? 'No internet. Log in needs a connection.' : err.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (f.id === 'f-pin') {
    try { await post('/api/me/pin', { current: $('#p-cur').value, next: $('#p-new').value }); closeSheet(); toast('PIN changed'); }
    catch (err) { showError(f, err.message); }
    return;
  }
  if (app.handlers.submit) app.handlers.submit(e, f);
});
document.addEventListener('change', e => {
  if (e.target.id === 'siteSel') {
    app.siteId = Number(e.target.value);
    try { localStorage.setItem('siteiq-site', String(app.siteId)); } catch (_) {}
    render(); return;
  }
  if (app.handlers.change) app.handlers.change(e, e.target);
});
document.addEventListener('input', e => { if (app.handlers.input) app.handlers.input(e, e.target); });
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
window.addEventListener('hashchange', () => { if (app.me) render(); });
window.addEventListener('siteiq:logout', () => { app.me = null; showLogin(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
