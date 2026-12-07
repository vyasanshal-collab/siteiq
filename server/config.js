// All settings come from environment variables (see .env.example).
const path = require('path');

function bool(v, d) { if (v === undefined || v === '') return d; return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()); }

function load(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const cfg = {
    production,
    port: Number(env.PORT || 3000),
    dbPath: env.DB_PATH || path.join(__dirname, '..', 'data', 'siteiq.db'),
    uploadDir: env.UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads'),
    cookieSecure: bool(env.COOKIE_SECURE, production),
    sessionDays: Number(env.SESSION_DAYS || 30),
    face: {
      provider: env.FACE_PROVIDER || (production ? 'aws' : 'mock'),
      region: env.AWS_REGION || 'ap-south-1',
      collection: env.REKOGNITION_COLLECTION || 'siteiq-workers',
      threshold: Number(env.FACE_MATCH_THRESHOLD || 95),
      mockMode: env.MOCK_FACE_MODE || 'accept',
      allowMockInProduction: bool(env.ALLOW_MOCK_FACE, false),
    },
    geo: {
      // Extra metres allowed on top of the site radius for phone GPS error.
      maxAccuracyAllowance: Number(env.GEO_ACCURACY_ALLOWANCE || 75),
    },
    maxPhotoBytes: Number(env.MAX_PHOTO_BYTES || 4 * 1024 * 1024),
  };
  if (cfg.production && cfg.face.provider === 'mock' && !cfg.face.allowMockInProduction) {
    throw new Error('FACE_PROVIDER=mock is not allowed in production. Set FACE_PROVIDER=aws (or ALLOW_MOCK_FACE=yes for a demo server only).');
  }
  return cfg;
}

module.exports = { load };
