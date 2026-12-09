import { z } from '@integrata/server-kit';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4100),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
  LOG_LEVEL: z.string().default('info'),
  /** Platform operators: create companies and their API keys (Bearer token). Unset = no platform API. */
  PLATFORM_TOKEN: z.string().min(32).optional(),
  /** Ledger's own address, for the links it makes (hand-over). Unset = the address the request came in on. */
  PUBLIC_URL: z.url().optional(),
});

const parsed = Env.parse(process.env);
export const env = { ...parsed, production: parsed.NODE_ENV === 'production' };
