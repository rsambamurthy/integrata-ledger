import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { gstinFor, newPan } from './helpers.js';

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
    const k = await keyFor(companyId, 'app:temp');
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
    // Each voucher in the list carries its own total (the screens' Amount column).
    expect(list.body.items[0].total).toBe('3000.00');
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
    const reader = await keyFor(companyId, 'app:reports', ['reports.view']);
    expect((await request(app).get('/api/v1/reports/balance-sheet?asOf=2027-03-31').set(reader)).status).toBe(200);
    expect((await request(app).post('/api/v1/years/2026-27/close').set(reader).send({})).status).toBe(403);
    const other = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Other Ltd', template: 'MSME_TRADING' });
    const otherKey = await keyFor(other.body.id, 'erp');
    const v = await request(app).get('/api/v1/vouchers?type=RV').set(gold);
    expect((await request(app).get(`/api/v1/vouchers/${v.body.items[0].id}`).set(otherKey)).status).toBe(404);
  });
});

describe('product names, tenants and GST over the API', () => {
  it('reserves Integrata product names and keeps one tenant per company and product', async () => {
    const c = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Names Ltd', template: 'MSME_TRADING' });
    const make = (product: string, productTenant?: string) => request(app).post(`/api/platform/companies/${c.body.id}/api-keys`).set(PLATFORM).send({ name: 'Test key', product, productTenant });
    expect((await make('tally')).body.code).toBe('INVALID_PRODUCT');
    expect((await make('ledger')).body.code).toBe('INVALID_PRODUCT');
    expect((await make('app:tally')).status).toBe(201);
    const gold = await make('gold', 'society-17');
    expect(gold.body.productTenant).toBe('society-17');
    expect((await make('gold', 'society-18')).status).toBe(409);
    expect((await make('gold', 'society-17')).status).toBe(201);
    const key = { authorization: `Bearer ${gold.body.key}` };
    const accs = await request(app).get('/api/v1/accounts').set(key);
    const id = (code: string) => accs.body.items.find((a: { code: string }) => a.code === code).id;
    const v = await request(app).post('/api/v1/vouchers').set(key).send({ type: 'RV', date: '2026-12-01', narration: 'Cash sale', lines: [{ accountId: id('1001'), debit: '10' }, { accountId: id('4002'), credit: '10' }] });
    expect(v.status).toBe(201);
    expect(v.body.sourceTenant).toBe('society-17');
  });

  it('registers a GSTIN, raises an invoice once per key, and serves GSTR-1 and GSTR-3B', async () => {
    const pan = newPan();
    const c = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Pumps Ltd', template: 'MSME_TRADING', pan, stateCode: '33' });
    const erp = await keyFor(c.body.id, 'erp');
    const admin = await keyFor(c.body.id, 'app:setup', ['gst.manage', 'parties.manage', 'accounts.manage']);
    const reg = await request(app).post('/api/v1/gst/registrations').set(admin).send({ gstin: gstinFor('33', pan), code: 'TN', name: 'Chennai', registeredFrom: '2020-04-01' });
    expect(reg.status).toBe(201);
    expect((await request(app).post('/api/v1/gst/registrations').set(erp).send({})).status).toBe(403);
    const types = await request(app).get('/api/v1/company').set(erp);
    expect(types.status).toBe(200);
    const accs = await request(app).get('/api/v1/accounts').set(erp);
    const id = (code: string) => accs.body.items.find((a: { code: string }) => a.code === code).id;
    const ar = accs.body.items.find((a: { code: string }) => a.code === '1100');
    const cust = await request(app).post('/api/v1/parties').set(erp).send({ kind: 'CUSTOMER', name: 'Anna Traders', partyTypeId: ar.partyTypeId, addresses: [{ gstin: gstinFor('33', newPan()) }] });
    expect(cust.status).toBe(201);
    const body = { direction: 'SALE', date: '2026-11-05', partyId: cust.body.id, source: { type: 'sales_invoice', id: 'SINV-42' },
      lines: [{ description: 'Pump', hsnSac: '8413', rate: 18, taxableValue: '25000', accountId: id('4001') }] };
    // A retry while the first is still running is told to wait; once done, the same key answers the same document.
    const [x, busy] = await Promise.all([
      request(app).post('/api/v1/tax-documents').set(erp).set('Idempotency-Key', 'sales-invoice-42').send(body),
      request(app).post('/api/v1/tax-documents').set(erp).set('Idempotency-Key', 'sales-invoice-42').send(body),
    ]);
    expect([x.status, busy.status]).toContain(201);
    const y = await request(app).post('/api/v1/tax-documents').set(erp).set('Idempotency-Key', 'sales-invoice-42').send(body);
    const first = x.status === 201 ? x : busy;
    expect(y.body.id).toBe(first.body.id);
    expect(first.body).toMatchObject({ number: 'TNI/2627/00001', sourceProduct: 'erp', sourceId: 'SINV-42', total: { amount: '29500.00' } });
    const list = await request(app).get('/api/v1/tax-documents?direction=SALE').set(erp);
    expect(list.body.total).toBe(1);
    const g1 = await request(app).get(`/api/v1/gst/returns/gstr-1?gstin=${reg.body.gstin}&from=2026-11-01&to=2026-11-30`).set(erp);
    expect(g1.body.b2b).toHaveLength(1);
    const g3 = await request(app).get(`/api/v1/gst/returns/gstr-3b?gstin=${reg.body.gstin}&from=2026-11-01&to=2026-11-30`).set(erp);
    expect(g3.body.outward['3.1a'].cgst.amount).toBe('2250.00');
    const o = await request(app).get('/api/v1/openapi.json');
    expect(o.body.paths['/tax-documents']).toBeTruthy();
  });

  it('answers the association question for one apartment', async () => {
    const c = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Lake View RWA', template: 'ASSOCIATION' });
    const gold = await keyFor(c.body.id, 'gold');
    const r = await request(app).post('/api/v1/gst/association/check').set(gold).send({ amount: '9000', months: 1, date: '2026-12-01' });
    expect(r.body).toMatchObject({ taxability: 'TAXABLE', rate: '18', tax: { amount: '1620.00' } });
    const q = await request(app).post('/api/v1/gst/association/check').set(gold).send({ amount: '22500', months: 3, date: '2026-12-01' });
    expect(q.body).toMatchObject({ taxability: 'EXEMPT', monthly: { amount: '7500.00' } });
    const s = await request(app).get('/api/v1/gst/association/2026-27').set(gold);
    expect(s.body.status).toBe('NOT_REQUIRED');
  });
});

describe('migration over the API', () => {
  it('needs a key given migration.run, and serves status and compare', async () => {
    const c = await request(app).post('/api/platform/companies').set(PLATFORM).send({ name: 'Park Avenue (migration)', template: 'ASSOCIATION' });
    const gold = await keyFor(c.body.id, 'gold');
    expect((await request(app).get('/api/v1/migration/status').set(gold)).status).toBe(403);
    const mig = await keyFor(c.body.id, 'gold', ['migration.run', 'reports.view']);
    const acc = await request(app).put('/api/v1/migration/accounts').set(mig).send({ accounts: [{ code: '4091', name: 'Garden', type: 'EXPENSE' }] });
    expect(acc.body).toMatchObject({ created: 1, updated: 0 });
    const v = await request(app).post('/api/v1/migration/vouchers').set(mig).send({ vouchers: [{ ref: 'je-1', number: 'PV-2025-26-0003', type: 'PV', date: '2025-06-01', status: 'POSTED', lines: [{ accountCode: '4091', debit: '250' }, { accountCode: '1001', credit: '250' }] }] });
    expect(v.body).toMatchObject({ imported: 1, problems: [] });
    expect((await request(app).get('/api/v1/migration/status').set(mig)).body.vouchers).toEqual({ POSTED: 1 });
    const cmp = await request(app).post('/api/v1/migration/compare').set(mig).send({ asOf: '2026-03-31', accounts: [{ code: '4091', debit: '250', credit: '0' }, { code: '1001', debit: '0', credit: '250' }] });
    expect(cmp.body.matches).toBe(true);
    const fin = await request(app).post('/api/v1/migration/finish').set(mig).send({});
    expect(fin.body.series).toEqual([{ type: 'PV', fy: '2025-26', last: 3 }]);
  });
});

describe('home address', () => {
  it('says what this is instead of "Cannot GET /"', async () => {
    const r = await request(app).get('/');
    expect(r.status).toBe(200);
    expect(r.text).toContain('Integrata Ledger');
    expect(r.text).toContain('/api/v1/openapi.json');
  });
});
