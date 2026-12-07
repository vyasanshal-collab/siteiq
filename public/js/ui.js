// Small UI helpers: escaping, formatting, sheets, toasts, camera, location.

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const inr = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
export function qty(n, unit) {
  const v = Number(n) || 0;
  if (unit === 'nos' || unit === 'bags') return Math.round(v).toLocaleString('en-IN');
  if (unit === 'MT') return v.toFixed(2);
  return (Math.round(v * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDay(day, today) {
  if (!day) return '';
  if (day === today) return 'Today';
  const y = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  if (day === y) return 'Yesterday';
  return `${Number(day.slice(8))} ${MON[Number(day.slice(5, 7)) - 1]}`;
}
export function fmtTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
}

let toastTimer;
export function toast(text, kind = '') {
  const el = $('#toast');
  el.textContent = text; el.className = 'toast ' + kind; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

let sheetClose = null;
export function openSheet(html, onClose) {
  const panel = $('#sheetPanel');
  panel.innerHTML = html;
  $('#sheet').hidden = false;
  sheetClose = onClose || null;
  const f = panel.querySelector('input:not([type=hidden]),select,textarea');
  if (f) setTimeout(() => f.focus(), 50);
  return panel;
}
export function closeSheet() {
  $('#sheet').hidden = true; $('#sheetPanel').innerHTML = '';
  if (sheetClose) { const f = sheetClose; sheetClose = null; f(); }
}
export function showError(panel, msg) {
  const el = panel.querySelector('.err');
  if (el) { el.textContent = msg; el.hidden = false; } else toast(msg, 'bad');
}

/** Resize and compress an image (Blob/File or canvas source) to a JPEG data URL. */
export async function toJpeg(source, maxSide = 1280, quality = 0.82) {
  let bmp = source;
  if (source instanceof Blob) bmp = await createImageBitmap(source);
  const w = bmp.videoWidth || bmp.width, h = bmp.videoHeight || bmp.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}

/**
 * Live camera capture (no gallery). Resolves to a JPEG data URL, or null if cancelled.
 * Used for face check-in and enrolment so old photos cannot be uploaded.
 */
export function captureLive({ title = 'Take photo', facing = 'environment', hint = '' } = {}) {
  return new Promise(resolve => {
    const el = document.createElement('div');
    el.className = 'camera';
    el.innerHTML = `<div class="cam-top"><b>${esc(title)}</b><button type="button" class="btn ghost" data-act="cancel">Cancel</button></div>
      <video playsinline autoplay muted></video><div class="cam-guide" aria-hidden="true"></div>
      <p class="cam-hint">${esc(hint)}</p>
      <div class="cam-bar"><button type="button" class="btn ghost" data-act="flip">Switch camera</button>
      <button type="button" class="shutter" data-act="shoot" aria-label="Take photo"></button><span style="width:120px"></span></div>`;
    document.body.appendChild(el);
    const video = el.querySelector('video');
    let stream = null, mode = facing;
    async function start() {
      if (stream) stream.getTracks().forEach(t => t.stop());
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
        video.srcObject = stream;
      } catch (e) {
        el.querySelector('.cam-hint').textContent = 'Camera is blocked. Allow camera access for this app in the phone settings, then try again.';
      }
    }
    function done(val) { if (stream) stream.getTracks().forEach(t => t.stop()); el.remove(); resolve(val); }
    el.addEventListener('click', async e => {
      const a = e.target.closest('[data-act]'); if (!a) return;
      if (a.dataset.act === 'cancel') done(null);
      if (a.dataset.act === 'flip') { mode = mode === 'user' ? 'environment' : 'user'; start(); }
      if (a.dataset.act === 'shoot' && video.videoWidth) done(await toJpeg(video, 1024, 0.85));
    });
    start();
  });
}

/** Current position, or null if unavailable/denied. */
export function getLocation(timeoutMs = 15000) {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 });
  });
}

/** Read a picked image file (for challans and bills) as a compressed JPEG. */
export async function fileToJpeg(input) {
  const f = input.files && input.files[0];
  if (!f) return null;
  return toJpeg(f, 1600, 0.8);
}

export function opts(list, val, label = x => x.name, value = x => x.id) {
  return list.map(x => `<option value="${esc(value(x))}" ${String(value(x)) === String(val) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
}
