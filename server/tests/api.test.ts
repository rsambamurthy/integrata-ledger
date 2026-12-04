import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();
const PLATFORM = { authorization: 'Bearer test-platform-token-0123456789abcdef0123' };

async function keyFor(companyId: string, product: string, permissions?: string[]) {
  const r = await request(app).post(`/api/platform/companies/${companyId}/api-keys`).set(PLATFORM).send({ name: `${product} key`, product, permissions });
  expect(r.status).toBe(201);
  return { authorization: `Bearer ${r.body.key}`, id: r.body.id as string };
}

describe('platform API', () => {
  it('needs the platform token', async () => {
    expect((await request(app).post('/api/platform/companies').send({})).status).toBe(401);
    expect((await request(app).post('/api/platform/companies').set({ authorization: 'Bearer wrong' }).send({})).status).toBe(401);
  });
});

describe('public API /api/v1', () => {
  let companyId = '', gold: { authorization: string; id: string }, acc: Record<string, string> = {};

  beforeAll(async () => {
    const c = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Park Avenue Owners Association', template: 'ASSOCIATION', stateCode: '33' });
    expect(c.status).toBe(201);
    companyId = c.body.id;
    gold = await keyFor(companyId, 'gold');
    const a = await request(app).get('/api/v1/accounts').set(gold);
    acc = Object.fromEntries(a.body.items.map((x: { code: string; id: string }) => [x.code, x.id]));
  });

  it('serves health and the OpenAPI description', async () => {
    expect((await request(app).get('/api/health')).body.ok).toBe(true);
    const o = await request(app).get('/api/v1/openapi.json');
    expect(o.status).toBe(200);
    expect(o.body.paths['/vouchers']).toBeTruthy();
  });

  it('refuses missing or revoked keys', async () => {
    expect((await request(app).get('/api/v1/company')).status).toBe(401);
    const k = await keyFor(companyId, 'temp');
    expect((await request(app).get('/api/v1/company').set(k)).status).toBe(200);
    await request(app).post(`/api/platform/companies/${companyId}/api-keys/${k.id}/revoke`).set(PLATFORM).expect(200);
    expect((await request(app).get('/api/v1/company').set(k)).status).toBe(401);
  });

  it('posts a receipt once per Idempotency-Key and lists it', async () => {
    const unit = await request(app).put('/api/v1/parties/external/flat/A-101').set(gold).send({ name: 'A-101', kind: 'UNIT' });
    expect(unit.status).toBe(200);
    const types = await request(app).get(`/api/v1/parties/${unit.body.id}`).set(gold);
    expect(types.status).toBe(200);
    const body = { type: 'RV', date: '2026-12-01', narration: 'Receipt RCP-001', source: { type: 'receipt', id: 'RCP-001' },
      lines: [{ accountId: acc['1001'], debit: '3000' }, { accountId: acc['3001'], credit: 3000 }] };
    const first = await request(app).post('/api/v1/vouchers').set(gold).set('Idempotency-Key', 'receipt-rcp-001').send(body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.number).toBe('RV-2026-27-0001');
    const again = await request(app).post('/api/v1/vouchers').set(gold).set('Idempotency-Key', 'receipt-rcp-001').send(body);
    expect(again.body.id).toBe(first.body.id);
    const list = await request(app).get('/api/v1/vouchers?type=RV').set(gold);
    expect(list.body.total).toBe(1);
    const tb = await request(app).get('/api/v1/reports/trial-balance?asOf=2027-03-31').set(gold);
    expect(tb.body.balanced).toBe(true);
  });

  it('answers 422 with the problems for a bad voucher, 400 for bad input', async () => {
    const bad = await request(app).post('/api/v1/vouchers').set(gold).send({ type: 'JV', date: '2026-12-01', narration: 'x',
      lines: [{ accountId: acc['1001'], debit: '10' }, { accountId: acc['3001'], credit: '9' }] });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('INVALID_VOUCHER');
    const shape = await request(app).post('/api/v1/vouchers').set(gold).send({ type: 'XX' });
    expect(shape.status).toBe(400);
  });

  it('cancels by the source event', async () => {
    const body = { type: 'PV', date: '2026-12-02', narration: 'Expense EXP-9', source: { type: 'expense', id: 'EXP-9' },
      lines: [{ accountId: acc['4005'], debit: '450' }, { accountId: acc['1001'], credit: '450' }] };
    const v = await request(app).post('/api/v1/vouchers').set(gold).send(body);
    expect(v.status).toBe(201);
    const c = await request(app).post('/api/v1/vouchers/cancel-by-source').set(gold).send({ type: 'expense', id: 'EXP-9', reason: 'Expense deleted in Gold' });
    expect(c.status).toBe(200);
    expect((await request(app).get(`/api/v1/vouchers/${v.body.id}`).set(gold)).body.status).toBe('CANCELLED');
  });

  it('a key only does what its permissions allow, and only in its company', async () => {
    const reader = await keyFor(companyId, 'reports', ['reports.view']);
    expect((await request(app).get('/api/v1/reports/balance-sheet?asOf=2027-03-31').set(reader)).status).toBe(200);
    expect((await request(app).post('/api/v1/years/2026-27/close').set(reader).send({})).status).toBe(403);
    const other = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Other Ltd', template: 'MSME_TRADING' });
    const otherKey = await keyFor(other.body.id, 'erp');
    const v = await request(app).get('/api/v1/vouchers?type=RV').set(gold);
    expect((await request(app).get(`/api/v1/vouchers/${v.body.items[0].id}`).set(otherKey)).status).toBe(404);
  });
});
