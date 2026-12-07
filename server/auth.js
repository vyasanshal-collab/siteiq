const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { HttpError, bad, forbidden, notFound } = require('./util');

const MAX_FAILS = 5, LOCK_MINUTES = 15;
const DUMMY_HASH = bcrypt.hashSync('not-a-real-pin', 10);

function hashPin(pin) {
  if (!/^\d{6}$/.test(String(pin || ''))) throw bad('PIN must be exactly 6 digits.');
  return bcrypt.hashSync(String(pin), 10);
}
function validMobile(m) { return /^[6-9]\d{9}$/.test(String(m || '')); }

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}

function makeAuth(db, cfg) {
  const getSession = db.prepare(`SELECT s.token, s.expires_at, u.id, u.name, u.role, u.vendor_id, u.active, v.name AS vendor_name
    FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN vendors v ON v.id = u.vendor_id WHERE s.token = ?`);
  const userSites = db.prepare('SELECT site_id FROM user_sites WHERE user_id = ?');

  function setCookie(res, token, maxAgeSec) {
    const parts = [`sid=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (cfg.cookieSecure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function login(mobile, pin) {
    const u = db.prepare('SELECT * FROM users WHERE mobile = ?').get(String(mobile || '').trim());
    const fail = new HttpError(401, 'Mobile number or PIN is wrong.', 'bad_login');
    if (!u || !u.active) { bcrypt.compareSync(String(pin || ''), DUMMY_HASH); throw fail; } // same timing as a real check
    if (u.locked_until && u.locked_until > new Date().toISOString()) throw new HttpError(429, `Too many wrong PINs. Try again after ${LOCK_MINUTES} minutes or ask the admin to reset your PIN.`, 'locked');
    if (!bcrypt.compareSync(String(pin || ''), u.pin_hash)) {
      const fails = u.failed_logins + 1;
      const lock = fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : null;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : fails, lock, u.id);
      throw fail;
    }
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(u.id);
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + cfg.sessionDays * 86400000).toISOString();
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, u.id, expires);
    return { token, user: u };
  }

  /** Express middleware: attaches req.user when a valid session cookie is present. */
  function loadUser(req, _res, next) {
    const token = parseCookies(req.headers.cookie).sid;
    if (token) {
      const s = getSession.get(token);
      if (s && s.active && s.expires_at > new Date().toISOString()) {
        req.user = { id: s.id, name: s.name, role: s.role, vendor_id: s.vendor_id, vendor_name: s.vendor_name, token };
        req.user.siteIds = s.role === 'admin'
          ? db.prepare('SELECT id FROM sites WHERE active = 1').all().map(r => r.id)
          : userSites.all(s.id).map(r => r.site_id);
      }
    }
    next();
  }

  function requireAuth(req, _res, next) {
    if (!req.user) return next(new HttpError(401, 'Please log in.', 'not_logged_in'));
    next();
  }
  const requireRole = (...roles) => (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Please log in.', 'not_logged_in'));
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };

  function assertSite(req, siteId) {
    const id = Number(siteId);
    if (!req.user.siteIds.includes(id)) throw notFound('Site not found or not assigned to you.');
    return id;
  }

  return { login, loadUser, requireAuth, requireRole, assertSite, setCookie, hashPin };
}

module.exports = { makeAuth, hashPin, validMobile, parseCookies };
