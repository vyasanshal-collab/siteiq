const express = require('express');
const path = require('path');
const { open } = require('./db');
const { makeAuth } = require('./auth');
const { createFaceProvider } = require('./face');
const { HttpError } = require('./util');

// Keys that carry money. Storekeepers and labour suppliers must never receive them.
const MONEY_KEYS = new Set(['rate', 'po_rate', 'bill_rate', 'amount', 'billed', 'payable', 'at_risk', 'approved_amount', 'value', 'price', 'cost', 'expense_auto_limit']);

function findMoney(obj, trail = '') {
  if (Array.isArray(obj)) { for (let i = 0; i < obj.length; i++) { const f = findMoney(obj[i], `${trail}[${i}]`); if (f) return f; } return null; }
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      if (MONEY_KEYS.has(k)) return `${trail}.${k}`;
      const f = findMoney(obj[k], `${trail}.${k}`); if (f) return f;
    }
  }
  return null;
}

function createApp(cfg, deps = {}) {
  const db = deps.db || open(cfg.dbPath);
  const face = deps.face || createFaceProvider(cfg.face);
  const auth = makeAuth(db, cfg);
  const audit = (userId, action, entity, entityId, detail) =>
    db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
      .run(userId || null, action, entity || null, entityId == null ? null : String(entityId), detail ? JSON.stringify(detail) : null);
  const ctx = { db, cfg, face, auth, audit };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Basic security headers.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'");
    next();
  });

  const jsonSmall = express.json({ limit: '8mb' }), jsonLarge = express.json({ limit: '80mb' });
  app.use('/api', (req, res, next) => (req.path === '/dar/import' ? jsonLarge : jsonSmall)(req, res, next));
  // Writes must be JSON from our own origin (blocks cross-site form posts).
  app.use('/api', (req, _res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!req.is('application/json')) return next(new HttpError(415, 'Send JSON.', 'bad_content_type'));
      const origin = req.headers.origin;
      if (origin) {
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        try { if (new URL(origin).host !== host) return next(new HttpError(403, 'Cross-site request blocked.', 'bad_origin')); }
        catch (_) { return next(new HttpError(403, 'Cross-site request blocked.', 'bad_origin')); }
      }
    }
    next();
  });
  app.use('/api', auth.loadUser);

  // Safety net: block any money field in responses to storekeepers, suppliers and clients.
  app.use('/api', (req, res, next) => {
    const json = res.json.bind(res);
    res.json = body => {
      if (req.user && (req.user.role === 'store' || req.user.role === 'supplier' || req.user.role === 'client')) {
        const leak = findMoney(body);
        if (leak) {
          console.error(`[money-guard] blocked ${leak} for ${req.user.role} on ${req.method} ${req.path}`);
          res.status(500);
          return json({ error: 'Internal error.', code: 'money_guard' });
        }
      }
      return json(body);
    };
    next();
  });

  const r = express.Router();
  require('./routes/session')(r, ctx);
  require('./routes/material')(r, ctx);
  require('./routes/labour')(r, ctx);
  require('./routes/expenses')(r, ctx);
  require('./routes/bills')(r, ctx);
  require('./routes/dashboard')(r, ctx);
  require('./routes/admin')(r, ctx);
  require('./routes/photos')(r, ctx);
  require('./routes/dar')(r, ctx);
  require('./routes/plan')(r, ctx);
  app.use('/api', r);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.', 'not_found')));

  // Android app (Trusted Web Activity) verification. Set ANDROID_PACKAGE (e.g. in.yourcompany.siteiq) and
  // ANDROID_SHA256 (one or more SHA-256 certificate fingerprints, comma-separated) from Play Console → App signing.
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const pkg = (process.env.ANDROID_PACKAGE || '').trim();
    const prints = (process.env.ANDROID_SHA256 || '').split(',').map(x => x.trim().toUpperCase()).filter(x => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(x));
    if (!pkg || !prints.length) return res.status(404).json([]);
    res.json([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: prints } }]);
  });

  // The phone app (static files). The service worker must not be cached long.
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    setHeaders(res, file) { if (file.endsWith('sw.js') || file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
  }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // Errors: plain messages, never stack traces.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Upload is too large.', code: 'too_large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.', code: 'bad_json' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. Try again.' : err.message, code: err.code || 'error' });
  });

  return { app, db, ctx };
}

module.exports = { createApp, findMoney, MONEY_KEYS };
