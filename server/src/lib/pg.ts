/** Postgres error details. Drizzle wraps the driver's error ("Failed query: …"), keeping it as `cause`. */
type PgError = { code?: string; constraint?: string; cause?: unknown };
const pgOf = (e: unknown): PgError => {
  const x = e as PgError | null;
  if (x?.code && /^[0-9A-Z]{5}$/.test(String(x.code))) return x;
  return (x?.cause as PgError | undefined) ?? {};
};
/** A unique index refused the row (optionally: that index). */
export const isUniqueViolation = (e: unknown, constraint?: string) => {
  const p = pgOf(e);
  return p.code === '23505' && (!constraint || String(p.constraint ?? '').includes(constraint));
};
