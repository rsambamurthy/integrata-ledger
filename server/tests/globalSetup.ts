/** A clean test database: drop everything, then run the real migrations (the same ones production runs). */
import pg from 'pg';

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger_test';
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;');
  await c.end();
  process.env.DATABASE_URL = url;
  const { runLedgerMigrations } = await import('../src/db/migrate.js');
  const { pool } = await import('../src/db/index.js');
  await runLedgerMigrations();
  await pool.end();
}
