'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { attachUser, csrfGuard } = require('./middleware/auth');
const { HttpError } = require('./services/errors');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org'],
          'connect-src': ["'self'", 'https://nominatim.openstreetmap.org'],
          'media-src': ["'self'", 'blob:'],
          'worker-src': ["'self'"],
          'upgrade-insecure-requests': config.cookieSecure ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      // OpenStreetMap verlangt einen Referer (Nutzungsrichtlinie der Kartenkacheln); nur die eigene Adresse, ohne Pfad
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: config.cookieSecure,
    })
  );
  // Kamera und Standort nur für die eigene Origin erlauben
  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  // Wachbuch-Einträge mit Fotos dürfen größer sein, alles andere bleibt klein
  const bigJson = express.json({ limit: '10mb' });
  const smallJson = express.json({ limit: '200kb' });
  app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/my/incidents' ? bigJson : smallJson)(req, res, next));
  app.use(cookieParser());

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // ---- API ----
  const api = express.Router();
  api.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // GPS-Tracker melden sich ohne Login und ohne CSRF-Header (eigene Absicherung per Geräte-/Webhook-Schlüssel)
  const tracker = require('./routes/tracker');
  api.use('/tracker', tracker.publicRouter);
  api.use(attachUser);
  api.use(csrfGuard);
  api.use(require('./routes/auth'));
  api.use(require('./routes/admin'));
  api.use(require('./routes/scan'));
  api.use(require('./routes/dashboard'));
  api.use(require('./routes/reports'));
  api.use(require('./routes/planning'));
  api.use(require('./routes/duty'));
  api.use(require('./routes/logbook'));
  api.use(require('./routes/portal'));
  api.use(require('./routes/staff'));
  api.use(require('./routes/billing'));
  api.use(require('./routes/selfservice'));
  api.use(require('./routes/emergency'));
  api.use(require('./routes/keys'));
  api.use(tracker.router);
  api.use((req, res, next) => next(new HttpError(404, 'API-Endpunkt nicht gefunden.')));
  app.use('/api', api);

  // ---- Statische Dateien ----
  const pub = path.join(__dirname, '..', 'public');
  app.use('/vendor/leaflet', express.static(path.join(__dirname, '..', 'node_modules', 'leaflet', 'dist'), { maxAge: '7d' }));
  app.use('/vendor/html5-qrcode', express.static(path.join(__dirname, '..', 'node_modules', 'html5-qrcode'), { maxAge: '7d' }));
  app.use(
    express.static(pub, {
      index: false,
      setHeaders(res, file) {
        if (file.endsWith('sw.js') || file.endsWith('.html') || file.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
        if (file.endsWith('sw.js')) res.setHeader('Service-Worker-Allowed', '/');
      },
    })
  );
  // SPA-Fallback (inkl. /s/<token> aus gescannten QR-Codes)
  app.get(/^\/(?!api\/|vendor\/).*/, (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(pub, 'index.html'));
  });

  // ---- Fehlerbehandlung ----
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.message;
    if (err.type === 'entity.parse.failed') { status = 400; message = 'Ungültiges JSON.'; }
    if (err.code === '23505') { status = 409; message = 'Eintrag existiert bereits (Duplikat).'; }
    if (err.code === '23503') { status = 409; message = 'Datensatz wird noch verwendet bzw. Verweis ungültig.'; }
    if (status >= 500) {
      console.error(err);
      message = 'Interner Serverfehler.';
    }
    res.status(status).json({ error: message, ...(err.extra || {}) });
  });

  return app;
}

module.exports = { createApp };
