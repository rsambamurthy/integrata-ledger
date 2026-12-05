/** Integrata Ledger's web app: the server kit's security set-up, the public and platform APIs, and the screens. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { errorHandler, healthHandler, HttpError, noStore, securityHeaders } from '@integrata/server-kit';
import { pool } from './db/index.js';
import { env } from './env.js';
import { platformRouter } from './routes/platform.js';
import { v1Router } from './routes/v1.js';
import { appRouter, handoverRouter } from './routes/app.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeaders({ https: env.production }));
  // Railway gives the deployed commit; the Dockerfile's APP_VERSION is used when it is set.
  const version = process.env.APP_VERSION && process.env.APP_VERSION !== 'dev' ? process.env.APP_VERSION : process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev';
  app.get('/api/health', healthHandler({ check: () => pool.query('select 1'), version }));
  // The public and platform APIs take bearer keys, no cookies; the screens' API has its own CSRF guard (routes/app.ts).
  app.use(handoverRouter());
  app.use('/api', noStore, express.json({ limit: '2mb' }));
  app.use('/api/v1', v1Router());
  // Ledger's screens: a session cookie (from a product's hand-over), read-only.
  app.use('/api/app', appRouter());
  app.use('/api/platform', platformRouter());
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found', undefined, 'NOT_FOUND')));
  // The screens (web/, built by the Dockerfile): files, then every other address opens the app. Without a build (the
  // API alone) the home address says what this is.
  const web = process.env.WEB_DIST ?? (env.production ? path.resolve('web/dist') : '');
  if (web && existsSync(path.join(web, 'index.html'))) {
    app.use('/assets', express.static(path.join(web, 'assets'), { immutable: true, maxAge: '1y', index: false }));
    app.use(express.static(web, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
  } else {
    app.get('/', (_req, res) => res.type('html').send(HOME(version)));
  }
  app.use(errorHandler());
  return app;
}

const HOME = (version: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Integrata Ledger</title><style>body{font:15px/1.6 Inter,system-ui,sans-serif;margin:0;color:#0f172a;background:#f8fafc}
header{background:#312e81;color:#fff;padding:20px 32px;font-size:20px;font-weight:600}main{max-width:720px;padding:24px 32px}
a{color:#312e81}code{background:#eef2ff;padding:1px 6px;border-radius:4px}</style></head><body>
<header>Integrata Ledger</header><main>
<p>Double-entry books for Integrata products and Indian MSMEs and associations. Open the books from SmartAppt Gold
(Accounting, then Open in Integrata Ledger); products use Ledger through its API.</p>
<ul><li>Service status: <a href="/api/health">/api/health</a></li>
<li>API description (OpenAPI): <a href="/api/v1/openapi.json">/api/v1/openapi.json</a></li></ul>
<p>Version <code>${version}</code> · Integratatech.ai Pvt Ltd</p></main></body></html>`;
