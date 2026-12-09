/**
 * Ledger's own screens: the hand-over from a product (`GET /handover/:token` → session cookie → the screens) and the
 * screens' API, `/api/app`. A session reads the books through the same `readRouter` as the public API, with the
 * session's (read-only) permissions; writes need the X-Requested-With header (the kit's CSRF guard).
 */
import { Router, type Request } from 'express';
import { ah, csrfGuard } from '@integrata/server-kit';
import { env } from '../env.js';
import { permissions, type Permission } from '../lib/permissions.js';
import { cookie, endSession, notSignedIn, openHandover, SESSION_COOKIE, SESSION_HOURS, sessionFor } from '../services/sessions.js';
import { readRouter } from './v1.js';

type Session = NonNullable<Awaited<ReturnType<typeof sessionFor>>>;
declare module 'express-serve-static-core' { interface Request { session?: Session } }

const setCookie = (value: string, maxAgeSeconds: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${env.production ? '; Secure' : ''}`;

/** `GET /handover/:token`: opens the link once and lands on the screens; an old or used link says so. */
export function handoverRouter() {
  const r = Router();
  r.get('/handover/:token', ah(async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    const opened = await openHandover(String(req.params.token), { ip: req.ip, agent: req.get('user-agent') });
    if (!opened) return res.redirect(303, '/signed-out?reason=link');
    res.set('Set-Cookie', setCookie(opened.token, SESSION_HOURS * 3600)).redirect(303, '/');
  }));
  return r;
}

export function appRouter() {
  const r = Router();
  r.use(csrfGuard());
  r.use(ah(async (req, _res, next) => {
    const s = await sessionFor(cookie(req.get('cookie'), SESSION_COOKIE));
    if (!s) throw notSignedIn();
    req.session = s;
    req.api = { keyId: s.id, companyId: s.companyId, product: s.product ?? 'ledger', productTenant: null, permissions: permissions.effective(s.permissions) as Set<Permission> };
    next();
  }));
  r.get('/me', (req: Request, res) => {
    const s = req.session!;
    res.json({
      user: { name: s.userName, email: s.userEmail }, via: s.via, product: s.product, returnUrl: s.returnUrl,
      company: { id: s.company.id, name: s.company.name, kind: s.company.kind, currency: s.company.currency, fyStartMonth: s.company.fyStartMonth },
      permissions: [...req.api!.permissions], expiresAt: s.expiresAt.toISOString(),
    });
  });
  r.post('/sign-out', ah(async (req, res) => {
    await endSession(req.session!.id, req.session!.companyId, req.session!.userRef);
    res.set('Set-Cookie', setCookie('', 0)).json({ signedOut: true, returnUrl: req.session!.returnUrl });
  }));
  r.use(readRouter());
  return r;
}
