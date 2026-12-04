import { createJobs, logger } from '@integrata/server-kit';
import { createApp } from './app.js';
import { env } from './env.js';
import { runLedgerMigrations } from './db/migrate.js';
import { sweepIdempotency } from './routes/v1.js';

await runLedgerMigrations();
logger.info('migrations applied');

const jobs = createJobs({ databaseUrl: env.DATABASE_URL, enabled: env.NODE_ENV !== 'test', logger });
jobs.defineJob('api.idempotencySweep', () => sweepIdempotency(), { policy: 'singleton' });
await jobs.start([{ name: 'api.idempotencySweep', cron: '30 2 * * *' }]);

createApp().listen(env.PORT, () => logger.info(`Integrata Ledger listening on ${env.PORT}`));
