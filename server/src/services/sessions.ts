/**
 * People on Ledger's screens. For now they come from a product they are signed in to (SmartAppt Gold's "Open in
 * Integrata Ledger"): the product asks, with its API key, for a one-time link for that person (`createHandover`), the
 * browser opens it (`openHandover`) and gets a session cookie. Sign in with Integrata comes next.
 *
 * Tokens are random, shown once and stored as SHA-256. Links last two minutes and work once; sessions last eight hours,
 * end after an hour without use, and can be ended (sign out). Sessions are read-only: `SESSION_PERMISSIONS`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { HttpError, z } from '@integrata/server-kit';
import { db, schema } from '../db/index.js';
import { audit } from '../lib/audit.js';
import type { Permission } from '../lib/permissions.js';

const { handoverLinks, sessions, companies } = schema;

export const LINK_MINUTES = 2;
export const SESSION_HOURS = 8;
export const IDLE_MINUTES = 60;
/** What a person may do on Ledger's screens today: read the books. */
export const SESSION_PERMISSIONS: Permission[] = ['reports.view', 'vouchers.view'];
export const SESSION_COOKIE = 'lg_session';

const token = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;
export const hashOf = (t: string) => createHash('sha256').update(t).digest('hex');

/** Where "Back to …" may go: an http(s) address (http only for localhost). */
const ReturnUrl = z.url().refine((u) => {
  const x = new URL(u);
  return x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(x.hostname));
}, { error: 'returnUrl must be an https address' });

export const HandoverBody = z.object({
  user: z.object({
    /** The person's id in the product. */
    ref: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    email: z.email().max(200).nullish(),
  }),
  returnUrl: ReturnUrl.nullish(),
});

export async function createHandover(companyId: string, product: string, body: z.infer<typeof HandoverBody>, baseUrl: string) {
  const t = token('lgh');
  const expiresAt = new Date(Date.now() + LINK_MINUTES * 60_000);
  await db.insert(handoverLinks).values({
    hash: hashOf(t), companyId, product, userRef: `${product}:${body.user.ref}`, userName: body.user.name,
    userEmail: body.user.email ?? null, returnUrl: body.returnUrl ?? null, expiresAt,
  });
  return { url: `${baseUrl.replace(/\/$/, '')}/handover/${t}`, expiresAt: expiresAt.toISOString() };
}

/** Opens a hand-over link once: a new session, or null when the link is unknown, used or out of date. */
export async function openHandover(t: string, meta: { ip?: string; agent?: string }) {
  return db.transaction(async (tx) => {
    const [link] = await tx.update(handoverLinks).set({ usedAt: new Date() })
      .where(and(eq(handoverLinks.hash, hashOf(t)), isNull(handoverLinks.usedAt), gt(handoverLinks.expiresAt, new Date())))
      .returning();
    if (!link) return null;
    const s = token('lgs');
    const [row] = await tx.insert(sessions).values({
      hash: hashOf(s), companyId: link.companyId, via: 'HANDOVER', product: link.product, userRef: link.userRef,
      userName: link.userName, userEmail: link.userEmail, returnUrl: link.returnUrl, permissions: SESSION_PERMISSIONS,
      expiresAt: new Date(Date.now() + SESSION_HOURS * 3_600_000),
    }).returning();
    await audit(tx, { companyId: link.companyId, entity: 'session', entityId: row.id, action: 'SIGNED_IN', actor: link.userRef, after: { via: 'HANDOVER', product: link.product, ip: meta.ip ?? null, agent: meta.agent?.slice(0, 200) ?? null } });
    return { token: s, session: row };
  });
}

/** The live session for a cookie token (idle time is checked and renewed at most once a minute). */
export async function sessionFor(t: string | undefined) {
  if (!t) return null;
  const s = await db.query.sessions.findFirst({ where: and(eq(sessions.hash, hashOf(t)), isNull(sessions.revokedAt)) });
  const now = Date.now();
  if (!s || s.expiresAt.getTime() <= now || now - s.lastSeenAt.getTime() > IDLE_MINUTES * 60_000) return null;
  if (now - s.lastSeenAt.getTime() > 60_000) await db.update(sessions).set({ lastSeenAt: new Date(now) }).where(eq(sessions.id, s.id));
  const company = await db.query.companies.findFirst({ where: eq(companies.id, s.companyId) });
  if (!company) return null;
  return { ...s, company };
}

export async function endSession(id: string, companyId: string, actor: string) {
  await db.transaction(async (tx) => {
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
    await audit(tx, { companyId, entity: 'session', entityId: id, action: 'SIGNED_OUT', actor });
  });
}

/** Cookie header → value of one cookie (no dependency for one cookie). */
export function cookie(header: string | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export const notSignedIn = () => new HttpError(401, 'Your session has ended. Open Integrata Ledger again from SmartAppt Gold.', undefined, 'SIGNED_OUT');
