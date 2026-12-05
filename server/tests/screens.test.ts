// Ledger's screens, step 1: a product hands one of its signed-in people over (one-time link → session cookie), and the
// session reads the books, read-only, through the same routes as the public API.
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db, schema } from '../src/db/index.js';
import { hashOf } from '../src/services/sessions.js';
import { company, cr, dr, post } from './helpers.js';

const app = createApp();
const PLATFORM = { authorization: 'Bearer test-platform-token-0123456789abcdef0123' };
const keyFor = async (companyId: string, product = 'gold', permissions?: string[]) => {
  const r = await request(app).post(`/api/platform/companies/${companyId}/api-keys`).set(PLATFORM).send({ name: 'Gold key', product, permissions });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return { authorization: `Bearer ${r.body.key}` };
};
const treasurer = { user: { ref: 'u-1', name: 'Asha Treasurer', email: 'asha@example.org' }, returnUrl: 'https://smartapptgold.integratatech.ai/accounting' };

async function signedIn() {
  const c = await company();
  await post(c.id, 'RV', '2026-06-01', [dr(c.acc('1001'), '2500'), cr(c.acc('3001'), '2500')]);
  const key = await keyFor(c.id);
  const h = await request(app).post('/api/v1/handover').set(key).send(treasurer);
  expect(h.status, JSON.stringify(h.body)).toBe(201);
  const path = new URL(h.body.url).pathname;
  const open = await request(app).get(path);
  expect(open.status).toBe(303);
  expect(open.headers.location).toBe('/');
  const set = open.headers['set-cookie'][0] as string;
  expect(set).toMatch(/^lg_session=lgs_[\w-]+; Path=\/; HttpOnly; SameSite=Lax/);
  return { c, key, path, cookie: set.split(';')[0], link: h.body };
}

describe("Ledger's screens: hand-over and sessions", () => {
  it('a product makes a two-minute, one-time link for its signed-in person', async () => {
    const { link, path } = await signedIn();
    expect(link.url).toMatch(/\/handover\/lgh_[\w-]{40,}$/);
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(2 * 60_000);
    // Stored as a hash only.
    const t = path.split('/').pop()!;
    const row = await db.query.handoverLinks.findFirst({ where: eq(schema.handoverLinks.hash, hashOf(t)) });
    expect(row).toMatchObject({ userRef: 'gold:u-1', userName: 'Asha Treasurer' });
    expect(JSON.stringify(row)).not.toContain(t);
    // Works once.
    const again = await request(app).get(path);
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe('/signed-out?reason=link');
    expect(again.headers['set-cookie']).toBeUndefined();
  });

  it('an out-of-date or made-up link signs nobody in', async () => {
    const c = await company();
    const h = await request(app).post('/api/v1/handover').set(await keyFor(c.id)).send(treasurer);
    const t = h.body.url.split('/').pop();
    await db.update(schema.handoverLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.handoverLinks.hash, hashOf(t)));
    expect((await request(app).get(`/handover/${t}`)).headers.location).toBe('/signed-out?reason=link');
    expect((await request(app).get('/handover/lgh_made-up')).headers.location).toBe('/signed-out?reason=link');
  });

  it('refuses a return address that is not https, and a key without reading rights', async () => {
    const c = await company();
    const bad = await request(app).post('/api/v1/handover').set(await keyFor(c.id)).send({ ...treasurer, returnUrl: 'javascript:alert(1)' });
    expect(bad.status).toBe(400);
    const posting = await request(app).post('/api/v1/handover').set(await keyFor(c.id, 'gold', ['vouchers.post'])).send(treasurer);
    expect(posting.status).toBe(403);
  });

  it('the session reads its own company\'s books through the same routes as the API', async () => {
    const { c, cookie } = await signedIn();
    const me = await request(app).get('/api/app/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user: { name: 'Asha Treasurer' }, via: 'HANDOVER', product: 'gold', returnUrl: treasurer.returnUrl, company: { id: c.id } });
    expect(me.body.permissions.sort()).toEqual(['reports.view', 'vouchers.view']);
    const tb = await request(app).get('/api/app/reports/trial-balance?asOf=2027-03-31').set('Cookie', cookie);
    expect(tb.status).toBe(200);
    expect(tb.body.rows.find((r: { code: string }) => r.code === '1001')).toMatchObject({ debit: { amount: '2500.00' } });
    const vs = await request(app).get('/api/app/vouchers').set('Cookie', cookie);
    expect(vs.body.total).toBe(1);
    expect((await request(app).get('/api/app/accounts').set('Cookie', cookie)).status).toBe(200);
    expect(me.headers['cache-control']).toMatch(/no-store/);
  });

  it('is read-only, needs the CSRF header to sign out, and ends on signing out', async () => {
    const { cookie } = await signedIn();
    // No write routes on the screens' API yet.
    expect((await request(app).post('/api/app/vouchers').set('Cookie', cookie).set('X-Requested-With', 'fetch').send({})).status).toBe(404);
    expect((await request(app).post('/api/app/sign-out').set('Cookie', cookie)).status).toBe(403);
    const out = await request(app).post('/api/app/sign-out').set('Cookie', cookie).set('X-Requested-With', 'fetch');
    expect(out.status).toBe(200);
    expect(out.body.returnUrl).toBe(treasurer.returnUrl);
    expect(out.headers['set-cookie'][0]).toMatch(/lg_session=; .*Max-Age=0/);
    const after = await request(app).get('/api/app/me').set('Cookie', cookie);
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('SIGNED_OUT');
  });

  it('no cookie, or one gone idle for an hour, is signed out', async () => {
    expect((await request(app).get('/api/app/me')).status).toBe(401);
    const { cookie } = await signedIn();
    const t = cookie.split('=')[1];
    await db.update(schema.sessions).set({ lastSeenAt: new Date(Date.now() - 61 * 60_000) }).where(eq(schema.sessions.hash, hashOf(t)));
    expect((await request(app).get('/api/app/me').set('Cookie', cookie)).status).toBe(401);
  });

  it("a session never sees another company's books", async () => {
    const { cookie } = await signedIn();
    const other = await company();
    const v = await post(other.id, 'RV', '2026-06-01', [dr(other.acc('1001'), '10'), cr(other.acc('3001'), '10')]);
    expect((await request(app).get(`/api/app/vouchers/${v.id}`).set('Cookie', cookie)).status).toBe(404);
  });
});
