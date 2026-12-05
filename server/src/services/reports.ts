/**
 * Reports, all from posted vouchers plus opening balances (cancelled and draft vouchers never count):
 * trial balance, ledger (account or party), profit and loss / income and expenditure, balance sheet, day book.
 * Amounts are worked out in paise and returned as `{ amount, currency }`.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema } from '../db/index.js';
import { fromPaise, money, toPaise, type Paise } from '../lib/money.js';

const { accounts, parties, vouchers, voucherLines } = schema;
type AccountRow = typeof accounts.$inferSelect;

const signed = (amount: string | null, side: 'DEBIT' | 'CREDIT' | null) => (side === 'CREDIT' ? -toPaise(amount) : toPaise(amount));
const opensBy = (a: { openingDate: string | null }, date: string) => !a.openingDate || a.openingDate <= date;
/** Debit-positive balance → the side it sits on. */
const side = (p: Paise) => ({ debit: money(p > 0 ? p : 0), credit: money(p < 0 ? -p : 0) });
/** Natural sign: assets and expenses are debit balances, the rest credit. */
const natural = (type: AccountRow['type'], p: Paise) => (type === 'ASSET' || type === 'EXPENSE' ? p : -p);

/** Posted movement (debit − credit, paise) per account between two dates (either end open). */
async function movements(companyId: string, from: string | null, to: string | null, partyId?: string, excludeClosing = false) {
  const r = await db.execute(sql`
    select l.account_id as id, coalesce(sum(l.debit), 0)::text as dr, coalesce(sum(l.credit), 0)::text as cr
    from voucher_lines l join vouchers v on v.id = l.voucher_id
    where v.company_id = ${companyId} and v.status = 'POSTED'
      ${from ? sql`and v.date >= ${from}` : sql``} ${to ? sql`and v.date <= ${to}` : sql``}
      ${partyId ? sql`and l.party_id = ${partyId}` : sql``}
      ${excludeClosing ? sql`and not exists (select 1 from year_closes yc where yc.closing_voucher_id = v.id)` : sql``}
    group by l.account_id`);
  return new Map((r.rows as { id: string; dr: string; cr: string }[]).map((x) => [x.id, toPaise(x.dr) - toPaise(x.cr)]));
}

async function chart(companyId: string) {
  return db.select().from(accounts).where(eq(accounts.companyId, companyId)).orderBy(asc(accounts.sortOrder), asc(accounts.code));
}

export async function trialBalance(companyId: string, asOf: string) {
  const [accs, mv] = await Promise.all([chart(companyId), movements(companyId, null, asOf)]);
  let dr = 0, cr = 0;
  const rows = accs.filter((a) => !a.isGroup).map((a) => {
    const bal = (opensBy(a, asOf) ? signed(a.openingBalance, a.openingSide) : 0) + (mv.get(a.id) ?? 0);
    if (bal > 0) dr += bal; else cr -= bal;
    return { accountId: a.id, code: a.code, name: a.name, type: a.type, ...side(bal) };
  }).filter((r) => r.debit.amount !== '0.00' || r.credit.amount !== '0.00');
  return { asOf, rows, totals: { debit: money(dr), credit: money(cr) }, balanced: dr === cr };
}

/** One account's ledger (optionally one party within a control account): opening, each line, running balance. */
export async function ledger(companyId: string, q: { accountId: string; partyId?: string; from: string; to: string }) {
  const a = await db.query.accounts.findFirst({ where: and(eq(accounts.id, q.accountId), eq(accounts.companyId, companyId)) });
  if (!a) throw new HttpError(404, 'Account not found', undefined, 'NOT_FOUND');
  const party = q.partyId ? await db.query.parties.findFirst({ where: and(eq(parties.id, q.partyId), eq(parties.companyId, companyId)) }) : null;
  if (q.partyId && !party) throw new HttpError(404, 'Party not found', undefined, 'NOT_FOUND');
  const dayBefore = new Date(Date.parse(`${q.from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const before = await movements(companyId, null, dayBefore, q.partyId);
  const openingSource = party ?? a;
  let running = (opensBy(openingSource, dayBefore) ? signed(openingSource.openingBalance, openingSource.openingSide) : 0) + (before.get(a.id) ?? 0);
  const opening = running;
  const lines = await db.select({
    voucherId: vouchers.id, number: vouchers.number, type: vouchers.type, date: vouchers.date, narration: vouchers.narration,
    lineNarration: voucherLines.narration, partyId: voucherLines.partyId, partyName: parties.name, debit: voucherLines.debit, credit: voucherLines.credit,
  }).from(voucherLines).innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId)).leftJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(and(eq(vouchers.companyId, companyId), eq(vouchers.status, 'POSTED'), eq(voucherLines.accountId, a.id),
      sql`${vouchers.date} between ${q.from} and ${q.to}`, q.partyId ? eq(voucherLines.partyId, q.partyId) : undefined))
    .orderBy(asc(vouchers.date), asc(vouchers.postedAt), asc(vouchers.number), asc(voucherLines.lineNo));
  const rows = lines.map((l) => {
    running += toPaise(l.debit) - toPaise(l.credit);
    return { ...l, narration: l.lineNarration ?? l.narration, debit: money(toPaise(l.debit)), credit: money(toPaise(l.credit)), balance: { ...money(Math.abs(running)), side: running >= 0 ? 'DR' : 'CR' } };
  });
  return {
    account: { id: a.id, code: a.code, name: a.name, type: a.type }, party: party ? { id: party.id, code: party.code, name: party.name } : null,
    from: q.from, to: q.to,
    opening: { ...money(Math.abs(opening)), side: opening >= 0 ? 'DR' : 'CR' },
    rows,
    closing: { ...money(Math.abs(running)), side: running >= 0 ? 'DR' : 'CR' },
  };
}

/**
 * Profit and loss for MSMEs, income and expenditure for associations: income and expense movements in the period.
 * The year-end closing voucher is left out, so a closed year still shows what it earned and spent.
 */
export async function profitAndLoss(companyId: string, from: string, to: string) {
  const [accs, mv] = await Promise.all([chart(companyId), movements(companyId, from, to, undefined, true)]);
  const pick = (type: 'INCOME' | 'EXPENSE') => accs.filter((a) => a.type === type && !a.isGroup)
    .map((a) => ({ accountId: a.id, code: a.code, name: a.name, subType: a.subType, p: natural(type, mv.get(a.id) ?? 0) }))
    .filter((r) => r.p !== 0);
  const income = pick('INCOME'), expense = pick('EXPENSE');
  const ti = income.reduce((s, r) => s + r.p, 0), te = expense.reduce((s, r) => s + r.p, 0);
  const out = (rows: typeof income) => rows.map(({ p, ...r }) => ({ ...r, amount: money(p) }));
  return { from, to, income: out(income), expense: out(expense), totalIncome: money(ti), totalExpense: money(te), surplus: money(ti - te), netSurplus: ti - te };
}

/** Balance sheet: asset, liability and equity balances, with the surplus not yet closed into equity. */
export async function balanceSheet(companyId: string, asOf: string) {
  const [accs, mv] = await Promise.all([chart(companyId), movements(companyId, null, asOf)]);
  const bal = (a: AccountRow) => (opensBy(a, asOf) ? signed(a.openingBalance, a.openingSide) : 0) + (mv.get(a.id) ?? 0);
  const group = (type: 'ASSET' | 'LIABILITY' | 'EQUITY') => accs.filter((a) => a.type === type && !a.isGroup)
    .map((a) => ({ accountId: a.id, code: a.code, name: a.name, subType: a.subType, scheduleIii: a.scheduleIii, p: natural(type, bal(a)) }))
    .filter((r) => r.p !== 0);
  const assets = group('ASSET'), liabilities = group('LIABILITY'), equity = group('EQUITY');
  const surplus = accs.filter((a) => a.type === 'INCOME' || a.type === 'EXPENSE').reduce((s, a) => s - bal(a), 0);
  const sum = (rows: { p: Paise }[]) => rows.reduce((s, r) => s + r.p, 0);
  const ta = sum(assets), tl = sum(liabilities) + sum(equity) + surplus;
  const out = (rows: typeof assets) => rows.map(({ p, ...r }) => ({ ...r, amount: money(p) }));
  return {
    asOf, assets: out(assets), liabilities: out(liabilities), equity: out(equity), surplusNotClosed: money(surplus),
    totalAssets: money(ta), totalLiabilitiesAndEquity: money(tl), balanced: ta === tl,
  };
}

/**
 * Total debits and credits posted to each account in a period (either end open), by account code — the figures a
 * product that draws its own statements needs (SmartAppt Gold's trial balance, income and expenditure, balance
 * sheet). Vouchers only, like those statements: opening balances typed on records and nothing else.
 */
export async function accountTotals(companyId: string, from: string | null, to: string) {
  const r = await db.execute(sql`
    select a.code, coalesce(sum(l.debit), 0)::text as debit, coalesce(sum(l.credit), 0)::text as credit
    from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id
    where v.company_id = ${companyId} and v.status = 'POSTED' ${from ? sql`and v.date >= ${from}` : sql``} and v.date <= ${to}
    group by a.code order by a.code`);
  const rows = (r.rows as { code: string; debit: string; credit: string }[])
    .map((x) => ({ code: x.code, debit: money(toPaise(x.debit)), credit: money(toPaise(x.credit)) }));
  return { from, to, rows };
}

/**
 * Posted vouchers with all their lines — those touching any of `accounts` (codes) when given, else all — in a period
 * (either end open). Lines name accounts by code and business partners by the product's own reference
 * (`<product>:<partyKind>`), and each voucher carries the product record it mirrors (`externalRef`), so a product that
 * draws its own ledgers, cash book, day book or receipts and payments can do so from Ledger's books. Capped at
 * `VOUCHER_LIMIT` (`truncated`).
 */
export const VOUCHER_LIMIT = 20_000;
export async function vouchersWithLines(companyId: string, product: string, q: { from?: string | null; to?: string | null; accounts?: string[]; partyKind?: string }) {
  const where = [eq(vouchers.companyId, companyId), eq(vouchers.status, 'POSTED')];
  if (q.from) where.push(sql`${vouchers.date} >= ${q.from}`);
  if (q.to) where.push(sql`${vouchers.date} <= ${q.to}`);
  if (q.accounts?.length) {
    where.push(sql`exists (select 1 from voucher_lines l join accounts a on a.id = l.account_id
      where l.voucher_id = ${vouchers.id} and a.code in (${sql.join(q.accounts.map((c) => sql`${c}`), sql`, `)}))`);
  }
  const vs = await db.select({
    id: vouchers.id, number: vouchers.number, type: vouchers.type, date: vouchers.date, narration: vouchers.narration,
    externalRef: vouchers.externalRef, sourceProduct: vouchers.sourceProduct, createdAt: vouchers.createdAt,
  }).from(vouchers).where(and(...where)).orderBy(asc(vouchers.date), asc(vouchers.createdAt), asc(vouchers.id)).limit(VOUCHER_LIMIT + 1);
  const truncated = vs.length > VOUCHER_LIMIT;
  const list = vs.slice(0, VOUCHER_LIMIT);
  const source = `${product}:${q.partyKind ?? 'bp'}`;
  const lines = list.length ? await db.select({
    voucherId: voucherLines.voucherId, id: voucherLines.id, lineNo: voucherLines.lineNo, accountCode: accounts.code,
    partyRef: sql<string | null>`case when ${parties.externalSource} = ${source} then ${parties.externalRef} end`,
    partyName: parties.name, debit: voucherLines.debit, credit: voucherLines.credit, narration: voucherLines.narration,
  }).from(voucherLines).innerJoin(accounts, eq(accounts.id, voucherLines.accountId)).leftJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(inArray(voucherLines.voucherId, list.map((v) => v.id))).orderBy(asc(voucherLines.lineNo)) : [];
  const byVoucher = new Map<string, typeof lines>();
  for (const l of lines) byVoucher.set(l.voucherId, [...(byVoucher.get(l.voucherId) ?? []), l]);
  return {
    from: q.from ?? null, to: q.to ?? null, truncated,
    vouchers: list.map((v) => ({
      id: v.id, number: v.number, type: v.type, date: v.date, narration: v.narration,
      externalRef: v.sourceProduct === product ? v.externalRef : null, createdAt: v.createdAt.toISOString(),
      lines: (byVoucher.get(v.id) ?? []).map((l) => ({
        id: l.id, accountCode: l.accountCode, partyRef: l.partyRef, partyName: l.partyName,
        debit: money(toPaise(l.debit)), credit: money(toPaise(l.credit)), narration: l.narration,
      })),
    })),
  };
}

/** Every posted voucher in a period with its lines, in date order. */
export async function dayBook(companyId: string, from: string, to: string) {
  const rows = await db.select({
    voucherId: vouchers.id, number: vouchers.number, type: vouchers.type, date: vouchers.date, narration: vouchers.narration,
    accountCode: accounts.code, accountName: accounts.name, partyName: parties.name, debit: voucherLines.debit, credit: voucherLines.credit,
  }).from(voucherLines).innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId)).innerJoin(accounts, eq(accounts.id, voucherLines.accountId))
    .leftJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(and(eq(vouchers.companyId, companyId), eq(vouchers.status, 'POSTED'), sql`${vouchers.date} between ${from} and ${to}`))
    .orderBy(asc(vouchers.date), asc(vouchers.postedAt), asc(vouchers.number), asc(voucherLines.lineNo));
  return { from, to, rows: rows.map((r) => ({ ...r, debit: money(toPaise(r.debit)), credit: money(toPaise(r.credit)) })) };
}

export { fromPaise };
