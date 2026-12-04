import { describe, expect, it } from 'vitest';
import { compareBooks, finishMigration, importAccounts, importParties, importVouchers, importYears, migrationStatus } from '../src/services/migration.js';
import { balanceSheet, profitAndLoss, trialBalance } from '../src/services/reports.js';
import { createVoucher } from '../src/services/vouchers.js';
import { company } from './helpers.js';

/** Park Avenue's books as Gold keeps them: its chart, units and a vendor, two years of entries, 2024-25 closed. */
const ACCOUNTS = {
  accounts: [
    { code: '1001', name: 'Cash in Hand', type: 'ASSET' as const },
    { code: '1002', name: 'Bank — HDFC', type: 'ASSET' as const, partyType: { name: 'Banks', side: 'BOTH' as const } },
    { code: '1004', name: 'Dues Receivable', type: 'ASSET' as const, partyType: { name: 'Units', side: 'RECEIVABLE' as const }, opening: { amount: '12000', side: 'DEBIT' as const, date: '2024-04-01' } },
    { code: '2004', name: 'Accounts Payable', type: 'LIABILITY' as const, partyType: { name: 'Vendors', side: 'PAYABLE' as const } },
    { code: '3001', name: 'Maintenance Income', type: 'INCOME' as const },
    { code: '4006', name: 'Lift Maintenance', type: 'EXPENSE' as const },
    { code: '4090', name: 'Pool upkeep (old)', type: 'EXPENSE' as const, isActive: false },
    { code: '5003', name: 'Opening Balance Equity', type: 'EQUITY' as const },
    { code: '5004', name: 'General Fund', type: 'EQUITY' as const },
  ],
};
const PARTIES = {
  parties: [
    { ref: 'bp-a101', code: 'UNT-00001', name: 'A-101', kind: 'UNIT' as const, partyType: 'Units', opening: { amount: '6000', side: 'DEBIT' as const } },
    { ref: 'bp-a102', code: 'UNT-00002', name: 'A-102', kind: 'UNIT' as const, partyType: 'Units' },
    { ref: 'bp-lift', name: 'Lift Co', kind: 'SUPPLIER' as const, partyType: 'Vendors', gstin: null },
  ],
};
const L = (accountCode: string, debit?: string, credit?: string, partyRef?: string) => ({ accountCode, debit, credit, partyRef });
const VOUCHERS = { vouchers: [
  { ref: 'je-1', number: 'JV-2024-25-0001', type: 'JV' as const, date: '2024-04-01', narration: 'Opening Balance — Cash in Hand', status: 'POSTED' as const, lines: [L('1001', '5000'), L('5003', undefined, '5000')] },
  { ref: 'je-2', number: 'DN-2024-25-0001', type: 'DN' as const, date: '2024-04-02', narration: 'Dues April', status: 'POSTED' as const, source: { type: 'DUES_BILL', id: 'bill-1' },
    lines: [L('1004', '3000', undefined, 'bp-a101'), L('1004', '3000', undefined, 'bp-a102'), L('3001', undefined, '6000')] },
  { ref: 'je-3', number: 'RV-2024-25-0001', type: 'RV', date: '2024-04-10', narration: 'A-101 paid', status: 'POSTED' as const, lines: [L('1001', '3000'), L('1004', undefined, '3000', 'bp-a101')] },
  { ref: 'je-4', number: 'PV-2024-25-0001', type: 'PV' as const, date: '2024-05-01', narration: 'Pool, before the account was closed', status: 'POSTED' as const, lines: [L('4090', '500'), L('1001', undefined, '500')] },
  { ref: 'je-5', number: 'PV-2024-25-0002', type: 'PV' as const, date: '2024-05-02', narration: 'Entered twice', status: 'CANCELLED' as const, cancelReason: 'Duplicate', lines: [L('4006', '700'), L('1001', undefined, '700')] },
  { ref: 'je-6', number: 'JV-2024-25-0002', type: 'JV' as const, date: '2024-06-01', narration: 'Lift bill', status: 'POSTED' as const, lines: [L('4006', '1200'), L('2004', undefined, '1200', 'bp-lift')] },
  { ref: 'je-7', number: 'JV-2024-25-0003', type: 'JV' as const, date: '2025-03-31', narration: 'Closing 2024-25', status: 'POSTED' as const,
    lines: [L('3001', '6000'), L('4006', undefined, '1200'), L('4090', undefined, '500'), L('5004', undefined, '4300')] },
  { ref: 'je-8', number: 'RV-2025-26-0007', type: 'RV' as const, date: '2025-04-05', narration: 'A-102 paid', status: 'POSTED' as const, lines: [L('1001', '3000'), L('1004', undefined, '3000', 'bp-a102')] },
  { ref: 'je-9', number: null, type: 'JV' as const, date: '2025-04-06', narration: 'Draft accrual', status: 'DRAFT' as const, lines: [L('4006', '100'), L('2004', undefined, '100', 'bp-lift')] },
] as const };
/** Gold's trial balance at 31 Mar 2026: total debits and credits of posted entries per account. */
const GOLD_TB = { asOf: '2026-03-31', accounts: [
  { code: '1001', debit: '11000', credit: '500' }, { code: '1004', debit: '6000', credit: '6000' }, { code: '2004', debit: '0', credit: '1200' },
  { code: '3001', debit: '6000', credit: '6000' }, { code: '4006', debit: '1200', credit: '1200' }, { code: '4090', debit: '500', credit: '500' },
  { code: '5003', debit: '0', credit: '5000' }, { code: '5004', debit: '0', credit: '4300' },
], parties: [{ ref: 'bp-a101', accountCode: '1004', balance: '0' }, { ref: 'bp-a102', accountCode: '1004', balance: '0' }, { ref: 'bp-lift', accountCode: '2004', balance: '-1200' }] };

async function migrated() {
  const c = await company('ASSOCIATION');
  const a = await importAccounts(c.id, ACCOUNTS, 'test');
  const p = await importParties(c.id, 'gold', PARTIES, 'test');
  const v = await importVouchers(c.id, 'gold', VOUCHERS as never, 'test');
  const y = await importYears(c.id, 'gold', { years: [{ financialYear: '2024-25', status: 'CLOSED', netSurplus: '4300', closingVoucherRef: 'je-7' }] }, 'test');
  const f = await finishMigration(c.id, 'gold', 'test');
  return { c, a, p, v, y, f };
}

describe('migration from Gold', () => {
  it('brings the books in with their numbers, status and closed years, and lists openings it did not apply', async () => {
    const { c, a, p, v } = await migrated();
    expect(a.openingsNotImported).toEqual([expect.objectContaining({ code: '1004' })]);
    expect(p).toMatchObject({ created: 3, problems: [] });
    expect(p.openingsNotImported).toEqual([expect.objectContaining({ ref: 'bp-a101' })]);
    expect(v).toMatchObject({ imported: 9, skipped: 0, problems: [] });
    expect(await migrationStatus(c.id, 'gold')).toMatchObject({ vouchers: { POSTED: 7, CANCELLED: 1, DRAFT: 1 }, parties: 3, years: [{ financialYear: '2024-25', status: 'CLOSED' }] });
    const tb = await trialBalance(c.id, '2026-03-31');
    expect(tb.balanced).toBe(true);
  });

  it('can be run again without bringing anything in twice', async () => {
    const { c } = await migrated();
    expect(await importVouchers(c.id, 'gold', VOUCHERS as never, 'test')).toMatchObject({ imported: 0, skipped: 9 });
    expect((await importParties(c.id, 'gold', PARTIES, 'test')).updated).toBe(3);
  });

  it('carries numbering on from the highest imported number', async () => {
    const { c, f } = await migrated();
    expect(f.series).toEqual(expect.arrayContaining([{ type: 'RV', fy: '2025-26', last: 7 }]));
    const next = await createVoucher(c.id, { type: 'RV', date: '2025-05-01', narration: 'After switch-over', post: true, lines: [{ accountId: c.acc('1001'), debit: '10' }, { accountId: c.acc('3002'), credit: '10' }] });
    expect(next.number).toBe('RV-2025-26-0008');
  });

  it("keeps the closed year's income and expenditure, and the fund on the balance sheet", async () => {
    const { c } = await migrated();
    const pl = await profitAndLoss(c.id, '2024-04-01', '2025-03-31');
    expect(pl.surplus.amount).toBe('4300.00');
    const bs = await balanceSheet(c.id, '2025-03-31');
    expect(bs.balanced).toBe(true);
    expect(bs.equity.find((e) => e.code === '5004')?.amount.amount).toBe('4300.00');
    await expect(createVoucher(c.id, { type: 'JV', date: '2024-12-01', narration: 'Late', post: true, lines: [{ accountId: c.acc('1001'), debit: '1' }, { accountId: c.acc('3001'), credit: '1' }] })).rejects.toMatchObject({ code: 'YEAR_CLOSED' });
  });

  it("reports what it couldn't bring in, with the reason, and imports the rest", async () => {
    const c = await company('ASSOCIATION');
    await importAccounts(c.id, ACCOUNTS, 'test');
    await importParties(c.id, 'gold', PARTIES, 'test');
    const r = await importVouchers(c.id, 'gold', { vouchers: [
      { ref: 'x-1', number: 'RV-2024-25-0001', type: 'RV', date: '2024-04-10', status: 'POSTED', lines: [L('1001', '100'), L('1004', undefined, '100')] },
      { ref: 'x-2', number: 'RV-2024-25-0002', type: 'RV', date: '2024-04-10', status: 'POSTED', lines: [L('1001', '100'), L('1004', undefined, '100', 'bp-unknown')] },
      { ref: 'x-3', number: 'RV-2024-25-0003', type: 'RV', date: '2024-04-10', status: 'POSTED', lines: [L('1001', '100'), L('3001', undefined, '99')] },
      { ref: 'x-4', number: 'RV-2024-25-0004', type: 'RV', date: '2024-04-10', status: 'POSTED', lines: [L('1001', '100'), L('3001', undefined, '100')] },
      { ref: 'x-5', number: 'RV-2024-25-0004', type: 'RV', date: '2024-04-11', status: 'POSTED', lines: [L('1001', '1'), L('3001', undefined, '1')] },
    ] }, 'test');
    expect(r.imported).toBe(1);
    expect(r.problems.map((x) => [x.ref, x.message])).toEqual([
      ['x-1', expect.stringMatching(/control account: name the party/)],
      ['x-2', 'Not in Ledger yet: party bp-unknown'],
      ['x-3', expect.stringMatching(/differ by 1.00/)],
      ['x-5', 'Number RV-2024-25-0004 is already used in Ledger'],
    ]);
  });

  it("matches Gold's trial balance and party balances to the paisa, and shows every difference", async () => {
    const { c } = await migrated();
    const same = await compareBooks(c.id, 'gold', GOLD_TB);
    expect(same).toMatchObject({ matches: true, accountDiffs: [], partyDiffCount: 0 });
    const off = await compareBooks(c.id, 'gold', { ...GOLD_TB,
      accounts: GOLD_TB.accounts.map((a) => (a.code === '4006' ? { ...a, debit: '1900' } : a)),
      parties: GOLD_TB.parties.map((p) => (p.ref === 'bp-lift' ? { ...p, balance: '-1300' } : p)) });
    expect(off.matches).toBe(false);
    expect(off.accountDiffs).toEqual([expect.objectContaining({ code: '4006', difference: { amount: '-700.00', currency: 'INR' } })]);
    expect(off.partyDiffs).toEqual([expect.objectContaining({ ref: 'bp-lift', difference: { amount: '100.00', currency: 'INR' } })]);
  });
});

describe('migration: expense heads tagged by vendor (Park Avenue)', () => {
  it('brings in lines tagged with any partner, and older lines with none', async () => {
    const c = await company('ASSOCIATION');
    await importAccounts(c.id, { accounts: [...ACCOUNTS.accounts, { code: '4005', name: 'Repairs & Maintenance', type: 'EXPENSE' as const, partyType: { name: 'Repairs vendors', side: 'PAYABLE' as const } }] }, 'test');
    await importParties(c.id, 'gold', PARTIES, 'test');
    const r = await importVouchers(c.id, 'gold', { vouchers: [
      { ref: 'pv-4', number: 'PV-2026-27-0004', type: 'PV', date: '2026-05-01', status: 'POSTED', lines: [L('4005', '1200', undefined, 'bp-lift'), L('1001', undefined, '1200')] },
      { ref: 'pv-5', number: 'PV-2026-27-0005', type: 'PV', date: '2026-05-02', status: 'POSTED', lines: [L('4005', '300'), L('1001', undefined, '300')] },
    ] }, 'test');
    expect(r).toMatchObject({ imported: 2, problems: [] });
  });
});

describe('migration: an asset head tagged by supplier (Park Avenue\'s Water Motor)', () => {
  it('a TAG head takes any partner; control accounts stay strict', async () => {
    const c = await company('ASSOCIATION');
    await importAccounts(c.id, { accounts: [...ACCOUNTS.accounts,
      { code: '1006', name: 'Water Motor', type: 'ASSET' as const, partyType: { name: 'Vendors', side: 'PAYABLE' as const }, partyMode: 'TAG' as const },
      { code: '4005', name: 'Repairs & Maintenance', type: 'EXPENSE' as const, partyType: { name: 'Vendors', side: 'PAYABLE' as const } }] }, 'test');
    await importParties(c.id, 'gold', PARTIES, 'test');
    const r = await importVouchers(c.id, 'gold', { vouchers: [
      { ref: 'cv-6', number: 'CV-2026-27-0006', type: 'CV', date: '2026-05-03', status: 'POSTED', lines: [L('1006', '11330', undefined, 'bp-a101'), L('4005', '1500', undefined, 'bp-a101'), L('1001', undefined, '12830')] },
      { ref: 'jv-x', number: 'JV-2026-27-0009', type: 'JV', date: '2026-05-04', status: 'POSTED', lines: [L('2004', '100', undefined, 'bp-a101'), L('1001', undefined, '100')] },
    ] }, 'test');
    expect(r.imported).toBe(1);
    expect(r.problems).toEqual([expect.objectContaining({ ref: 'jv-x', message: expect.stringMatching(/not the kind of party Accounts Payable takes/) })]);
  });
});
