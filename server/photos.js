const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { bad } = require('./util');

const TYPES = { jpeg: 'jpg', jpg: 'jpg', png: 'png', webp: 'webp' };

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

/** Decode a data: URL photo, check it is really an image, save it, record it. */
function savePhoto(db, cfg, { dataUrl, kind, siteId, userId }) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Photo must be a JPEG, PNG or WEBP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > cfg.maxPhotoBytes) throw bad('Photo is too large. Retake it.');
  const ext = sniff(buf);
  if (!ext || ext !== TYPES[m[1]]) throw bad('Photo is not a valid image file.');
  const id = crypto.randomUUID();
  const month = new Date().toISOString().slice(0, 7);
  const rel = path.join(kind, month, `${id}.${ext}`);
  const abs = path.join(cfg.uploadDir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf, { mode: 0o600 });
  db.prepare('INSERT INTO photos (id, kind, site_id, path, created_by) VALUES (?,?,?,?,?)').run(id, kind, siteId || null, rel, userId);
  return { id, buffer: buf };
}

function deletePhoto(db, cfg, id) {
  if (!id) return;
  const p = db.prepare('SELECT path FROM photos WHERE id = ?').get(id);
  if (p) { try { fs.unlinkSync(path.join(cfg.uploadDir, p.path)); } catch (_) {} db.prepare('DELETE FROM photos WHERE id = ?').run(id); }
}

module.exports = { savePhoto, deletePhoto, sniff };
