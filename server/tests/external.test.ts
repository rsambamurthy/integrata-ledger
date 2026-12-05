import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { cancelExternal, syncExternal } from '../src/services/external.js';
import { importAccounts, importParties, importVouchers, importYears } from '../src/services/migration.js';
import { accountTotals, profitAndLoss, trialBalance, vouchersWithLines } from '../src/services/reports.js';
import { db, schema } from '../src/db/index.js';
import { and, eq } from 'drizzle-orm';
import { company } from './helpers.js';

/** An association that switched over: its chart and partners are in Ledger; Gold keeps each entry in step. */
async function connected() {
  const c = await company();
  await importAccounts(c.id, { accounts: [
    { code: '1001', name: 'Cash in Hand', type: 'ASSET' },
    { code: '1004', name: 'Dues Receivable', type: 'ASSET', partyType: { name: 'Units', side: 'RECEIVABLE' }, partyMode: 'CONTROL' },
    { code: '3001', name: 'Maintenance Income', type: 'INCOME' },
    { code: '4005', name: 'Repairs', type: 'EXPENSE' },
    { code: '5004', name: 'General Fund', type: 'EQUITY' },
  ] }, 'test');
  await importParties(c.id, 'gold', { parties: [{ ref: 'bp-a101', name: 'A-101', kind: 'UNIT', partyType: 'Units' }] }, 'test');
  return c;
}
const L = (accountCode: string, debit?: string, credit?: string, partyRef?: string) => ({ accountCode, debit, credit, partyRef });
const receipt = (over: Record<string, unknown> = {}) => ({
  type: 'RV' as const, date: '2026-12-01', narration: 'A-101 paid', status: 'POSTED' as const, number: 'RV-2026-27-0240',
  lines: [L('1001', '3000'), L('1004', undefined, '3000', 'bp-a101')], ...over,
});
const live = (companyId: string, ref: string) => db.select().from(schema.vouchers)
  .where(and(eq(schema.vouchers.companyId, companyId), eq(schema.vouchers.externalRef, ref))).orderBy(schema.vouchers.createdAt);
const cash = async (companyId: string) => (await trialBalance(companyId, '2027-03-31')).rows.find((r: { code: string }) => r.code === '1001');

describe('vouchers kept in step with a product record', () => {
  it('creates once with the product\'s number, then does nothing for the same entry', async () => {
    const c = await connected();
    expect(await syncExternal(c.id, 'gold', 'je-1', receipt(), 'gold')).toMatchObject({ result: 'CREATED', voucher: { number: 'RV-2026-27-0240', status: 'POSTED' } });
    expect(await syncExternal(c.id, 'gold', 'je-1', receipt(), 'gold')).toMatchObject({ result: 'UNCHANGED' });
    expect(await live(c.id, 'je-1')).toHaveLength(1);
  });

  it('posts a draft with its number, in place', async () => {
    const c = await connected();
    expect(await syncExternal(c.id, 'gold', 'je-2', receipt({ status: 'DRAFT', number: null }), 'gold')).toMatchObject({ result: 'CREATED', voucher: { number: null, status: 'DRAFT' } });
    expect(await syncExternal(c.id, 'gold', 'je-2', receipt(), 'gold')).toMatchObject({ result: 'POSTED', voucher: { number: 'RV-2026-27-0240' } });
    expect(await live(c.id, 'je-2')).toHaveLength(1);
  });

  it('never edits a posted voucher: a changed entry cancels it and a new one (-R2) takes its place', async () => {
    const c = await connected();
    await syncExternal(c.id, 'gold', 'je-3', receipt(), 'gold');
    const r = await syncExternal(c.id, 'gold', 'je-3', receipt({ lines: [L('1001', '3500'), L('1004', undefined, '3500', 'bp-a101')] }), 'gold');
    expect(r).toMatchObject({ result: 'REPLACED', voucher: { number: 'RV-2026-27-0240-R2', status: 'POSTED' } });
    const all = await live(c.id, 'je-3');
    expect(all.map((v) => [v.number, v.status, v.cancelReason])).toEqual([['RV-2026-27-0240', 'CANCELLED', 'Changed in gold'], ['RV-2026-27-0240-R2', 'POSTED', null]]);
    expect(await cash(c.id)).toMatchObject({ debit: { amount: '3500.00' } });
    // Sent again: nothing more happens.
    expect((await syncExternal(c.id, 'gold', 'je-3', receipt({ lines: [L('1001', '3500'), L('1004', undefined, '3500', 'bp-a101')] }), 'gold')).result).toBe('UNCHANGED');
  });

  it('cancels when the product cancels, and when it deletes', async () => {
    const c = await connected();
    await syncExternal(c.id, 'gold', 'je-4', receipt(), 'gold');
    expect(await syncExternal(c.id, 'gold', 'je-4', receipt({ status: 'CANCELLED', cancelReason: 'Payment undone' }), 'gold')).toMatchObject({ result: 'CANCELLED' });
    expect((await live(c.id, 'je-4'))[0].cancelReason).toBe('Payment undone');
    await syncExternal(c.id, 'gold', 'je-5', receipt({ number: 'RV-2026-27-0241' }), 'gold');
    expect(await cancelExternal(c.id, 'gold', 'je-5', 'Deleted in Gold', 'gold')).toMatchObject({ result: 'CANCELLED' });
    expect(await cancelExternal(c.id, 'gold', 'je-5', 'Deleted in Gold', 'gold')).toMatchObject({ result: 'ABSENT' });
    expect(await cancelExternal(c.id, 'gold', 'never-sent', 'Deleted in Gold', 'gold')).toMatchObject({ result: 'ABSENT', voucher: null });
    expect(await cash(c.id)).toBeUndefined();
  });

  it('lists the accounts and partners Ledger does not have yet, so the product can send them first', async () => {
    const c = await connected();
    await expect(syncExternal(c.id, 'gold', 'je-6', receipt({ lines: [L('1009', '10'), L('1004', undefined, '10', 'bp-b202')] }), 'gold'))
      .rejects.toMatchObject({ code: 'NOT_IN_LEDGER', details: { accounts: ['1009'], parties: ['bp-b202'] } });
  });

  it('carries on from a migrated voucher: the same record, changed after switching over', async () => {
    const c = await connected();
    await importVouchers(c.id, 'gold', { vouchers: [{ ref: 'je-7', ...receipt({ number: 'RV-2026-27-0001', narration: 'Migrated' }) }] } as never, 'test');
    expect((await syncExternal(c.id, 'gold', 'je-7', receipt({ number: 'RV-2026-27-0001', narration: 'Migrated' }), 'gold')).result).toBe('UNCHANGED');
    expect(await syncExternal(c.id, 'gold', 'je-7', receipt({ number: 'RV-2026-27-0001', narration: 'Migrated', status: 'CANCELLED' }), 'gold')).toMatchObject({ result: 'CANCELLED' });
  });

  it('a year closed after switching over leaves its closing entry out of income and expenditure', async () => {
    const c = await connected();
    await syncExternal(c.id, 'gold', 'je-8', { type: 'JV', date: '2026-06-01', narration: 'Dues', status: 'POSTED', number: 'JV-2026-27-0001',
      lines: [L('1004', '1000', undefined, 'bp-a101'), L('3001', undefined, '1000')] }, 'gold');
    await syncExternal(c.id, 'gold', 'je-9', { type: 'JV', date: '2027-03-31', narration: 'Closing 2026-27', status: 'POSTED', number: 'JV-2026-27-0002',
      lines: [L('3001', '1000'), L('5004', undefined, '1000')] }, 'gold');
    await importYears(c.id, 'gold', { years: [{ financialYear: '2026-27', status: 'CLOSED', netSurplus: '1000', closingVoucherRef: 'je-9' }] }, 'test');
    const pl = await profitAndLoss(c.id, '2026-04-01', '2027-03-31');
    expect(pl.surplus.amount).toBe('1000.00');
  });

  it('gives each account\'s posted debits and credits for a period, by code (drafts, cancelled and later ones left out)', async () => {
    const c = await connected();
    await syncExternal(c.id, 'gold', 't-1', receipt({ number: 'RV-1' }), 'gold');
    await syncExternal(c.id, 'gold', 't-2', receipt({ number: 'RV-2', status: 'DRAFT' }), 'gold');
    await syncExternal(c.id, 'gold', 't-3', receipt({ number: 'RV-3', status: 'CANCELLED' }), 'gold');
    await syncExternal(c.id, 'gold', 't-4', receipt({ number: 'RV-4', date: '2027-04-02' }), 'gold');
    await syncExternal(c.id, 'gold', 't-5', receipt({ number: 'RV-5', date: '2026-03-31' }), 'gold');
    const t = await accountTotals(c.id, '2026-04-01', '2027-03-31');
    expect(t.rows).toEqual([
      { code: '1001', debit: { amount: '3000.00', currency: 'INR' }, credit: { amount: '0.00', currency: 'INR' } },
      { code: '1004', debit: { amount: '0.00', currency: 'INR' }, credit: { amount: '3000.00', currency: 'INR' } },
    ]);
    expect((await accountTotals(c.id, null, '2027-03-31')).rows[0].debit.amount).toBe('6000.00');
  });

  it('gives posted vouchers with every line, partners by the product\'s reference, the record each mirrors', async () => {
    const c = await connected();
    await syncExternal(c.id, 'gold', 'v-1', receipt({ number: 'RV-1', date: '2026-05-01' }), 'gold');
    await syncExternal(c.id, 'gold', 'v-2', { type: 'JV', date: '2026-06-01', narration: 'Repairs', status: 'POSTED', number: 'JV-1', lines: [L('4005', '200'), L('3001', undefined, '200')] }, 'gold');
    await syncExternal(c.id, 'gold', 'v-3', receipt({ number: 'RV-3', status: 'CANCELLED', date: '2026-06-02' }), 'gold');
    const all = await vouchersWithLines(c.id, 'gold', { from: '2026-04-01', to: '2027-03-31' });
    expect(all.truncated).toBe(false);
    expect(all.vouchers.map((v) => [v.number, v.externalRef])).toEqual([['RV-1', 'v-1'], ['JV-1', 'v-2']]);
    expect(all.vouchers[0].lines).toEqual([
      expect.objectContaining({ accountCode: '1001', partyRef: null, debit: { amount: '3000.00', currency: 'INR' } }),
      expect.objectContaining({ accountCode: '1004', partyRef: 'bp-a101', partyName: 'A-101', credit: { amount: '3000.00', currency: 'INR' } }),
    ]);
    const cash = await vouchersWithLines(c.id, 'gold', { to: '2027-03-31', accounts: ['1001'] });
    expect(cash.vouchers.map((v) => v.number)).toEqual(['RV-1']);
    // Another product's key sees the voucher but not Gold's references.
    expect((await vouchersWithLines(c.id, 'erp', { accounts: ['1001'] })).vouchers[0]).toMatchObject({ externalRef: null, lines: [expect.anything(), expect.objectContaining({ partyRef: null })] });
  });

  it('is on the public API for product keys', async () => {
    const app = createApp();
    const PLATFORM = { authorization: 'Bearer test-platform-token-0123456789abcdef0123' };
    const c = await connected();
    const k = await request(app).post(`/api/platform/companies/${c.id}/api-keys`).set(PLATFORM).send({ name: 'gold', product: 'gold' });
    const gold = { authorization: `Bearer ${k.body.key}` };
    const put = await request(app).put('/api/v1/vouchers/external/je-10').set(gold).send(receipt({ number: 'RV-2026-27-0300' }));
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ result: 'CREATED', voucher: { number: 'RV-2026-27-0300' } });
    const cancel = await request(app).post('/api/v1/vouchers/external/je-10/cancel').set(gold).send({ reason: 'Deleted in Gold' });
    expect(cancel.body).toMatchObject({ result: 'CANCELLED' });
    const missing = await request(app).put('/api/v1/vouchers/external/je-11').set(gold).send(receipt({ lines: [L('1009', '10'), L('1001', undefined, '10')] }));
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('NOT_IN_LEDGER');
    const totals = await request(app).get('/api/v1/reports/account-totals?from=2026-04-01&to=2027-03-31').set(gold);
    expect(totals.status).toBe(200);
    expect(totals.body.rows).toEqual([]);
    const vs = await request(app).get('/api/v1/reports/vouchers?to=2027-03-31&accounts=1001,1002').set(gold);
    expect(vs.status).toBe(200);
    expect(vs.body).toMatchObject({ truncated: false, vouchers: [] });
  });
});
