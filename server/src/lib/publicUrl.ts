import type { Request } from 'express';
import { env } from '../env.js';

/** Ledger's own address for links it makes: PUBLIC_URL, else the address the request came in on (behind Railway's proxy). */
export const publicUrl = (req: Request) => env.PUBLIC_URL ?? `${req.protocol}://${req.get('host')}`;
