import { describe, expect, it } from 'vitest';
import { cancelVoucher } from '../src/services/vouchers.js';
import { balanceSheet, dayBook, ledger, profitAndLoss, trialBalance } from '../src/services/reports.js';
import { closeYear, previewClose, reopenYear } from '../src/services/yearEnd.js';
import { company, cr, dr, party, post } from './helpers.js';

/** A small association year: dues raised and collected, expenses paid, one entry cancelled. */
async function books() {
  const c = await company();
  const a101 = await party(c.id, 'UNIT', 'A-101', c.type('Units'));
  const a102 = await party(c.id, 'UNIT', 'A-102', c.type('Units'));
  const lift = await party(c.id, 'SUPPLIER', 'Lift Co', c.type('Vendors'));
  await post(c.id, 'SI', '2026-04-01', [dr(c.acc('1004'), '3000', a101.id), dr(c.acc('1004'), '3000', a102.id), cr(c.acc('3001'), '6000')]);
  await post(c.id, 'RV', '2026-04-05', [dr(c.acc('1001'), '3000'), cr(c.acc('1004'), '3000', a101.id)]);
  await post(c.id, 'PI', '2026-04-10', [dr(c.acc('4006'), '1200'), cr(c.acc('2004'), '1200', lift.id)]);
  await post(c.id, 'PV', '2026-04-20', [dr(c.acc('2004'), '1200', lift.id), cr(c.acc('1001'), '1200')]);
  const wrong = await post(c.id, 'PV', '2026-04-21', [dr(c.acc('4001'), '999'), cr(c.acc('1001'), '999')]);
  await cancelVoucher(c.id, wrong.id, 'Wrong account', 'test');
  return { c, a101, a102, lift };
}

describe('reports', () => {
  it('trial balance balances and ignores cancelled vouchers', async () => {
    const { c } = await books();
    const tb = await trialBalance(c.id, '2027-03-31');
    expect(tb.balanced).toBe(true);
    expect(tb.totals.debit.amount).toBe('6000.00');
    expect(tb.rows.find((r) => r.code === '4001')).toBeUndefined();
  });

  it('a unit ledger runs its balance from the opening', async () => {
    const { c, a101, a102 } = await books();
    const l = await ledger(c.id, { accountId: c.acc('1004'), partyId: a101.id, from: '2026-04-01', to: '2026-04-30' });
    expect(l.opening.amount).toBe('0.00');
    expect(l.rows.map((r) => r.balance.amount)).toEqual(['3000.00', '0.00']);
    expect(l.closing).toMatchObject({ amount: '0.00' });
    const later = await ledger(c.id, { accountId: c.acc('1004'), partyId: a102.id, from: '2026-05-01', to: '2026-05-31' });
    expect(later.opening).toMatchObject({ amount: '3000.00', side: 'DR' });
    expect(later.rows).toHaveLength(0);
  });

  it('income and expenditure and the balance sheet agree', async () => {
    const { c } = await books();
    const pl = await profitAndLoss(c.id, '2026-04-01', '2027-03-31');
    expect(pl.totalIncome.amount).toBe('6000.00');
    expect(pl.totalExpense.amount).toBe('1200.00');
    expect(pl.surplus.amount).toBe('4800.00');
    const bs = await balanceSheet(c.id, '2027-03-31');
    expect(bs.balanced).toBe(true);
    expect(bs.surplusNotClosed.amount).toBe('4800.00');
    expect(bs.totalAssets.amount).toBe('4800.00');
    const book = await dayBook(c.id, '2026-04-01', '2026-04-30');
    expect(new Set(book.rows.map((r) => r.number)).size).toBe(4);
  });

  it('closes the year into the general fund and reopens it', async () => {
    const { c } = await books();
    const before = await previewClose(c.id, '2026-27');
    expect(before).toMatchObject({ status: 'OPEN', drafts: 0, surplusAccount: { code: '5004' } });
    const closed = await closeYear(c.id, '2026-27', { actor: 'test' });
    expect(closed.status).toBe('CLOSED');
    // The year still shows what it earned and spent; the surplus now sits in equity.
    expect((await profitAndLoss(c.id, '2026-04-01', '2027-03-31')).surplus.amount).toBe('4800.00');
    const bs = await balanceSheet(c.id, '2027-03-31');
    expect(bs.surplusNotClosed.amount).toBe('0.00');
    expect(bs.equity.find((e) => e.code === '5004')?.amount.amount).toBe('4800.00');
    expect(bs.balanced).toBe(true);
    await expect(closeYear(c.id, '2026-27')).rejects.toMatchObject({ code: 'ALREADY_CLOSED' });

    await reopenYear(c.id, '2026-27', 'Audit adjustment', 'test');
    const again = await balanceSheet(c.id, '2027-03-31');
    expect(again.surplusNotClosed.amount).toBe('4800.00');
    await post(c.id, 'JV', '2027-03-31', [dr(c.acc('4009'), '500'), cr(c.acc('2003'), '500')]);
    await closeYear(c.id, '2026-27', { actor: 'test' });
    expect((await balanceSheet(c.id, '2027-03-31')).equity.find((e) => e.code === '5004')?.amount.amount).toBe('4300.00');
  });

  it('a deficit is debited to the fund', async () => {
    const c = await company();
    await post(c.id, 'PV', '2026-06-01', [dr(c.acc('4001'), '700'), cr(c.acc('1001'), '700')]);
    await post(c.id, 'RV', '2026-06-02', [dr(c.acc('1001'), '200'), cr(c.acc('3002'), '200')]);
    await closeYear(c.id, '2026-27');
    const bs = await balanceSheet(c.id, '2027-03-31');
    expect(bs.equity.find((e) => e.code === '5004')?.amount.amount).toBe('-500.00');
    expect(bs.balanced).toBe(true);
  });
});
