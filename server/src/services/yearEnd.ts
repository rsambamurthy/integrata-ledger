/**
 * Year-end close, as in Gold: the preview shows the year's income, expenses and surplus; closing posts one journal
 * voucher on the last day of the year that empties every income and expense account into the surplus account, and
 * then locks the year (no voucher in it can be added, posted, changed or cancelled). Reopening cancels that voucher
 * and unlocks the year.
 */
import { and, eq, sql } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { yearBounds } from '../lib/fy.js';
import { fromPaise, toPaise } from '../lib/money.js';
import { getCompany, surplusAccount } from './companies.js';
import { profitAndLoss } from './reports.js';
import { cancelVoucher, createVoucher } from './vouchers.js';

const { yearCloses, vouchers, accounts } = schema;

export async function previewClose(companyId: string, fy: string) {
  const c = await getCompany(companyId);
  const { from, to } = yearBounds(fy, c.fyStartMonth);
  const pl = await profitAndLoss(companyId, from, to);
  const drafts = await db.select({ n: sql<number>`count(*)::int` }).from(vouchers)
    .where(and(eq(vouchers.companyId, companyId), eq(vouchers.financialYear, fy), eq(vouchers.status, 'DRAFT')));
  const surplus = await surplusAccount(companyId);
  const state = await db.query.yearCloses.findFirst({ where: and(eq(yearCloses.companyId, companyId), eq(yearCloses.financialYear, fy)) });
  return { ...pl, financialYear: fy, from, to, drafts: drafts[0].n, surplusAccount: surplus ? { id: surplus.id, code: surplus.code, name: surplus.name } : null, status: state?.status ?? 'OPEN' };
}

export async function closeYear(companyId: string, fy: string, opts: { surplusAccountId?: string; actor?: string | null } = {}) {
  const p = await previewClose(companyId, fy);
  if (p.status === 'CLOSED') throw new HttpError(422, `Financial year ${fy} is already closed`, undefined, 'ALREADY_CLOSED');
  if (p.drafts > 0) throw new HttpError(422, `Financial year ${fy} still has ${p.drafts} draft voucher(s): post or cancel them first`, undefined, 'DRAFTS_OPEN');
  const surplusId = opts.surplusAccountId ?? p.surplusAccount?.id;
  const surplus = surplusId ? await db.query.accounts.findFirst({ where: and(eq(accounts.id, surplusId), eq(accounts.companyId, companyId)) }) : null;
  if (!surplus || surplus.type !== 'EQUITY' || surplus.isGroup) throw new HttpError(422, 'Choose an equity account for the surplus', undefined, 'SURPLUS_ACCOUNT');

  // Income accounts carry credit balances (debit them to empty), expenses debit balances (credit them); an account
  // sitting on the unusual side is emptied from the other side.
  type Line = { accountId: string; debit?: string; credit?: string; narration: string };
  const empty = (accountId: string, amount: string, normal: 'debit' | 'credit'): Line => {
    const p = toPaise(amount), side = p >= 0 ? normal : normal === 'debit' ? 'credit' : 'debit';
    return { accountId, [side]: fromPaise(Math.abs(p)), narration: `Closing ${fy}` };
  };
  const lines: Line[] = [
    ...p.income.map((r) => empty(r.accountId, r.amount.amount, 'debit')),
    ...p.expense.map((r) => empty(r.accountId, r.amount.amount, 'credit')),
  ].filter((l) => (l.debit ?? l.credit) !== '0.00');
  const net = p.netSurplus;
  if (net > 0) lines.push({ accountId: surplus.id, credit: fromPaise(net), narration: `Net surplus ${fy}` });
  if (net < 0) lines.push({ accountId: surplus.id, debit: fromPaise(-net), narration: `Net deficit ${fy}` });

  let closingVoucherId: string | null = null;
  if (lines.length >= 2) {
    const v = await createVoucher(companyId, {
      type: 'JV', date: p.to, narration: `Year-end close ${fy}`, lines, post: true,
      source: { product: 'ledger', type: 'year_close', id: fy }, idempotencyKey: `year_close:${fy}:${Date.now()}`,
    }, opts.actor);
    closingVoucherId = v.id;
  }
  await db.transaction(async (tx) => {
    await tx.insert(yearCloses).values({ companyId, financialYear: fy, status: 'CLOSED', netSurplus: fromPaise(net), closingVoucherId, closedBy: opts.actor ?? null })
      .onConflictDoUpdate({ target: [yearCloses.companyId, yearCloses.financialYear], set: { status: 'CLOSED', netSurplus: fromPaise(net), closingVoucherId, closedBy: opts.actor ?? null, closedAt: new Date(), reopenedAt: null, reopenedBy: null } });
    await audit(tx, { companyId, entity: 'year', entityId: fy, action: 'CLOSE', actor: opts.actor, after: { netSurplus: fromPaise(net), closingVoucherId } });
  });
  return previewClose(companyId, fy);
}

export async function reopenYear(companyId: string, fy: string, reason: string, actor?: string | null) {
  const row = await db.query.yearCloses.findFirst({ where: and(eq(yearCloses.companyId, companyId), eq(yearCloses.financialYear, fy)) });
  if (!row || row.status !== 'CLOSED') throw new HttpError(422, `Financial year ${fy} is not closed`, undefined, 'NOT_CLOSED');
  await db.transaction(async (tx) => {
    await tx.update(yearCloses).set({ status: 'REOPENED', reopenedBy: actor ?? null, reopenedAt: new Date() }).where(eq(yearCloses.id, row.id));
    await audit(tx, { companyId, entity: 'year', entityId: fy, action: 'REOPEN', actor, after: { reason } });
  });
  if (row.closingVoucherId) await cancelVoucher(companyId, row.closingVoucherId, `Year ${fy} reopened: ${reason}`, actor);
  return previewClose(companyId, fy);
}
