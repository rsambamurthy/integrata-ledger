import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '../src/db/index.js';
import { balanceSheet, profitAndLoss, trialBalance } from '../src/services/reports.js';
import { cancelVoucher, createVoucher, getVoucher, postVoucher, updateDraft } from '../src/services/vouchers.js';
import { closeYear } from '../src/services/yearEnd.js';
import { company, cr, dr, party, post } from './helpers.js';

const fails = async (p: Promise<unknown>, code: string) => { await expect(p).rejects.toMatchObject({ code }); };

describe('vouchers', () => {
  it('posts a balanced voucher with a number per type and financial year', async () => {
    const c = await company();
    const a = await post(c.id, 'RV', '2026-05-10', [dr(c.acc('1001'), '1000'), cr(c.acc('3001'), 1000)]);
    const b = await post(c.id, 'RV', '2026-06-01', [dr(c.acc('1001'), '250.50'), cr(c.acc('3002'), '250.50')]);
    const d = await post(c.id, 'RV', '2027-04-01', [dr(c.acc('1001'), '1'), cr(c.acc('3002'), '1')]);
    expect([a.number, b.number, d.number]).toEqual(['RV-2026-27-0001', 'RV-2026-27-0002', 'RV-2027-28-0001']);
    const v = await getVoucher(c.id, b.id);
    expect(v.status).toBe('POSTED');
    expect(v.lines).toHaveLength(2);
  });

  it('refuses unbalanced, one-sided, negative and too-short vouchers', async () => {
    const c = await company();
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '99.99')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '100')]), 'TOO_FEW_LINES');
    await fails(post(c.id, 'JV', '2026-05-10', [{ accountId: c.acc('1001'), debit: '10', credit: '10' }, cr(c.acc('3001'), '0')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '-10'), cr(c.acc('3001'), '-10')]), 'INVALID_VOUCHER');
  });

  it('needs a party of the right type on a control account, and none elsewhere', async () => {
    const c = await company();
    const flat = await party(c.id, 'UNIT', 'A-101', c.type('Units'));
    const vendor = await party(c.id, 'SUPPLIER', 'Lift Co', c.type('Vendors'));
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500'), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500', vendor.id), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-05-10', [dr(c.acc('1001'), '500', flat.id), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    const ok = await post(c.id, 'JV', '2026-05-10', [dr(c.acc('1004'), '500', flat.id), cr(c.acc('3001'), '500')]);
    expect(ok.status).toBe('POSTED');
  });

  it("refuses another company's accounts", async () => {
    const c = await company(), other = await company();
    await fails(post(c.id, 'JV', '2026-05-10', [dr(other.acc('1001'), '1'), cr(c.acc('3001'), '1')]), 'INVALID_VOUCHER');
  });

  it('answers the same idempotency key with the first voucher', async () => {
    const c = await company();
    const lines = [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '100')];
    const first = await post(c.id, 'RV', '2026-05-10', lines, { idempotencyKey: 'gold:receipt:1' });
    const again = await post(c.id, 'RV', '2026-05-10', lines, { idempotencyKey: 'gold:receipt:1' });
    expect(again.id).toBe(first.id);
    expect(again.replayed).toBe(true);
    const [x, y] = await Promise.all([
      post(c.id, 'RV', '2026-05-11', lines, { idempotencyKey: 'gold:receipt:2' }),
      post(c.id, 'RV', '2026-05-11', lines, { idempotencyKey: 'gold:receipt:2' }),
    ]);
    expect(x.id).toBe(y.id);
  });

  it('keeps drafts editable, then posts and cancels with a reason', async () => {
    const c = await company();
    const d = await createVoucher(c.id, { type: 'PV', date: '2026-07-01', narration: 'Lift AMC', lines: [dr(c.acc('4006'), '800'), cr(c.acc('1001'), '800')] }, 'test');
    expect(d.status).toBe('DRAFT');
    await updateDraft(c.id, d.id, { date: '2026-07-02', narration: 'Lift AMC July', lines: [dr(c.acc('4006'), '900'), cr(c.acc('1001'), '900')] }, 'test');
    const p = await postVoucher(c.id, d.id, 'test');
    expect(p.status).toBe('POSTED');
    await fails(updateDraft(c.id, d.id, { date: '2026-07-02', narration: 'x', lines: [dr(c.acc('4006'), '1'), cr(c.acc('1001'), '1')] }), 'NOT_DRAFT');
    await expect(cancelVoucher(c.id, d.id, '', 'test')).rejects.toBeTruthy();
    const x = await cancelVoucher(c.id, d.id, 'Entered twice', 'test');
    expect(x.status).toBe('CANCELLED');
  });

  it('refuses vouchers in a closed financial year', async () => {
    const c = await company();
    await post(c.id, 'RV', '2026-05-10', [dr(c.acc('1001'), '100'), cr(c.acc('3001'), '100')]);
    await closeYear(c.id, '2026-27', { actor: 'test' });
    await fails(post(c.id, 'RV', '2026-06-10', [dr(c.acc('1001'), '1'), cr(c.acc('3001'), '1')]), 'YEAR_CLOSED');
  });
});

describe('voucher numbers', () => {
  it('a draft has no number until it is posted, so cancelled drafts leave no gap', async () => {
    const c = await company();
    const lines = [dr(c.acc('1001'), '10'), cr(c.acc('3002'), '10')];
    const draft = await createVoucher(c.id, { type: 'RV', date: '2026-08-01', narration: 'Draft', lines }, 'test');
    expect(draft.number).toBeNull();
    await cancelVoucher(c.id, draft.id, 'Not needed', 'test');
    const a = await post(c.id, 'RV', '2026-08-02', lines);
    const d2 = await createVoucher(c.id, { type: 'RV', date: '2026-08-03', narration: 'Draft 2', lines }, 'test');
    const b = await postVoucher(c.id, d2.id, 'test');
    expect([a.number, b.number]).toEqual(['RV-2026-27-0001', 'RV-2026-27-0002']);
  });

  it('numbers each product in its own series when the company asks, and the statements are the same either way', async () => {
    const shared = await company(), split = await company();
    await db.update(schema.companies).set({ seriesPerProduct: true }).where(eq(schema.companies.id, split.id));
    const enter = async (c: Awaited<ReturnType<typeof company>>) => {
      const gold = (amount: string, date: string) => createVoucher(c.id, { type: 'RV', date, narration: 'Gold receipt', post: true, source: { product: 'gold' }, lines: [dr(c.acc('1001'), amount), cr(c.acc('3001'), amount)] });
      const erp = (amount: string, date: string) => createVoucher(c.id, { type: 'RV', date, narration: 'ERP receipt', post: true, source: { product: 'erp' }, lines: [dr(c.acc('1001'), amount), cr(c.acc('3002'), amount)] });
      const own = (amount: string, date: string) => post(c.id, 'PV', date, [dr(c.acc('4008'), amount), cr(c.acc('1001'), amount)]);
      return [await gold('3000', '2026-04-05'), await erp('1500', '2026-04-06'), await gold('2000', '2026-05-01'), await own('700', '2026-05-02')].map((v) => v.number);
    };
    expect(await enter(shared)).toEqual(['RV-2026-27-0001', 'RV-2026-27-0002', 'RV-2026-27-0003', 'PV-2026-27-0001']);
    expect(await enter(split)).toEqual(['GOLD-RV-2026-27-0001', 'ERP-RV-2026-27-0001', 'GOLD-RV-2026-27-0002', 'PV-2026-27-0001']);

    const strip = <T extends object>(r: T) => JSON.parse(JSON.stringify(r, (k, v) => (k === 'accountId' ? undefined : v)));
    for (const [run, args] of [[trialBalance, ['2027-03-31']], [balanceSheet, ['2027-03-31']], [profitAndLoss, ['2026-04-01', '2027-03-31']]] as const) {
      const a = await (run as (id: string, ...x: string[]) => Promise<object>)(shared.id, ...args);
      const b = await (run as (id: string, ...x: string[]) => Promise<object>)(split.id, ...args);
      expect(strip(b)).toEqual(strip(a));
    }
  });
});

describe('business partners on income and expense heads (tags for analysis)', () => {
  it('any partner may tag an expense head that takes one; a receivable stays strict', async () => {
    const c = await company();
    const { db, schema } = await import('../src/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db.update(schema.accounts).set({ partyTypeId: c.type('Units') }).where(eq(schema.accounts.id, c.acc('4006')));
    const lift = await party(c.id, 'SUPPLIER', 'Cooper Elevators', c.type('Vendors'));
    const flat = await party(c.id, 'UNIT', 'A-101', c.type('Units'));
    const ok = await post(c.id, 'PV', '2026-07-01', [dr(c.acc('4006'), '800', lift.id), cr(c.acc('1001'), '800')]);
    expect(ok.status).toBe('POSTED');
    await fails(post(c.id, 'PV', '2026-07-02', [dr(c.acc('4006'), '800'), cr(c.acc('1001'), '800')]), 'INVALID_VOUCHER');
    await fails(post(c.id, 'JV', '2026-07-03', [dr(c.acc('1004'), '500', lift.id), cr(c.acc('3001'), '500')]), 'INVALID_VOUCHER');
    const fine = await post(c.id, 'JV', '2026-07-03', [dr(c.acc('1004'), '500', flat.id), cr(c.acc('3001'), '500')]);
    expect(fine.status).toBe('POSTED');
  });
});
