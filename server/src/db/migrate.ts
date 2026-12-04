import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from './index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Versioned migrations from ./drizzle (made with `npm run db:generate`), run on start. */
export const runLedgerMigrations = () => migrate(db, { migrationsFolder: path.resolve(here, '../../../drizzle') });
