import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../env.js';
import * as schema from './schema.js';

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX });
export const db = drizzle(pool, { schema });
export type Db = typeof db;
/** A transaction or the database: services take either. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db;
export { schema };
