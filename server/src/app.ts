/** Integrata Ledger's web app: the server kit's security set-up, the public API and the platform API. */
import express from 'express';
import { errorHandler, healthHandler, HttpError, noStore, securityHeaders } from '@integrata/server-kit';
import { pool } from './db/index.js';
import { env } from './env.js';
import { platformRouter } from './routes/platform.js';
import { v1Router } from './routes/v1.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeaders({ https: env.production }));
  app.get('/api/health', healthHandler({ check: () => pool.query('select 1') }));
  // Bearer keys, no cookies: the CSRF guard is not needed on these APIs.
  app.use('/api', noStore, express.json({ limit: '2mb' }));
  app.use('/api/v1', v1Router());
  app.use('/api/platform', platformRouter());
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found', undefined, 'NOT_FOUND')));
  app.use(errorHandler());
  return app;
}
