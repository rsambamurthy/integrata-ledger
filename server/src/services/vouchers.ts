/**
 * Vouchers: the one place an entry gets into the books. Every product (Gold, the ERP, VendorGate) and every screen
 * goes through `createVoucher`, so the checks are made once:
 * - at least two lines, each a debit or a credit (never both, never negative), debits equal credits (to the paisa);
 * - every account and party belongs to the company; no posting to a group account or an inactive one;
 * - a control account's line names a party of its type (the sub-ledger), and only control accounts take parties;
 * - the date is not in a closed financial year;
 * - one `idempotencyKey` per company: the same event never posts twice (the first voucher is answered again).
 * Numbers follow Gold's scheme, per company, type and financial year: RV-2026-27-0001. A voucher is numbered when it
 * is posted (drafts have no number), so a cancelled draft leaves no gap. A company may number each product's vouchers
 * in its own series (`series_per_product`: GOLD-RV-2026-27-0001, ERP-RV-…); entries made in Ledger itself stay in the
 * shared series. Numbers are labels only: no report reads them.
 */
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema, type Tx } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { isUniqueViolation } from '../lib/pg.js';
import { financialYear, isDate } from '../lib/fy.js';
import { fromPaise, toPaise } from '../lib/money.js';

const { vouchers, voucherLines, accounts, parties, numberSeries, yearCloses, companies } = schema;

export type VoucherType = 'RV' | 'PV' | 'JV' | 'BV' | 'CV' | 'DN' | 'CN' | 'SI' | 'PI';
export interface LineInput { accountId: string; partyId?: string | null; debit?: string | number; credit?: string | number; narration?: string | null }
export interface VoucherInput {
  type: VoucherType; date: string; narration: string; lines: LineInput[];
  /** Post at once (products' automatic postings) or keep as a draft (manual entry, approval). */
  post?: boolean;
  /** The product record it came from; `tenant` is the product's own workspace (Gold's association id). */
  source?: { product: string; tenant?: string | null; type?: string | null; id?: string | null };
  idempotencyKey?: string | null;
}

const bad = (message: string, code: string, details?: unknown) => new HttpError(422, message, details, code);

async function assertOpenYear(tx: Tx, companyId: string, fy: string) {
  const closed = await tx.query.yearCloses.findFirst({ where: and(eq(yearCloses.companyId, companyId), eq(yearCloses.financialYear, fy), eq(yearCloses.status, 'CLOSED')) });
  if (closed) throw bad(`Financial year ${fy} is closed. Reopen it to change its vouchers.`, 'YEAR_CLOSED');
}

/**
 * Checks the lines and gives them back in paise with their accounts. `history` (migration only) lets past entries
 * keep lines on accounts that have since been made inactive.
 */
export async function checkLines(tx: Tx, companyId: string, lines: LineInput[], opts: { history?: boolean } = {}) {
  const problems: { path: string; message: string }[] = [];
  if (lines.length < 2) throw bad('A voucher needs at least two lines', 'TOO_FEW_LINES');
  const cooked = lines.map((l, i) => {
    let debit = 0, credit = 0;
    try { debit = toPaise(l.debit ?? 0); credit = toPaise(l.credit ?? 0); } catch { problems.push({ path: `lines.${i}`, message: 'Amounts must be numbers with at most two decimals' }); }
    if (debit < 0 || credit < 0) problems.push({ path: `lines.${i}`, message: 'Amounts cannot be negative' });
    if ((debit > 0) === (credit > 0)) problems.push({ path: `lines.${i}`, message: 'Each line is either a debit or a credit' });
    return { ...l, debit, credit, i };
  });
  const accountIds = [...new Set(lines.map((l) => l.accountId))];
  const partyIds = [...new Set(lines.map((l) => l.partyId).filter(Boolean) as string[])];
  const accs = await tx.select().from(accounts).where(and(eq(accounts.companyId, companyId), inArray(accounts.id, accountIds)));
  const pts = partyIds.length ? await tx.select().from(parties).where(and(eq(parties.companyId, companyId), inArray(parties.id, partyIds))) : [];
  for (const l of cooked) {
    const a = accs.find((x) => x.id === l.accountId);
    if (!a) { problems.push({ path: `lines.${l.i}.accountId`, message: 'Account not found in this company' }); continue; }
    if (a.isGroup) problems.push({ path: `lines.${l.i}.accountId`, message: `${a.code} ${a.name} is a group account; post to one of its accounts` });
    if (!a.isActive && !opts.history) problems.push({ path: `lines.${l.i}.accountId`, message: `${a.code} ${a.name} is inactive` });
    const p = l.partyId ? pts.find((x) => x.id === l.partyId) : null;
    if (l.partyId && !p) problems.push({ path: `lines.${l.i}.partyId`, message: 'Party not found in this company' });
    // Control accounts (dues, vendors' dues, banks) are sub-ledgers: a party of their own type, always. A TAG head —
    // and any income or expense head — names a business partner for analysis (spend per vendor, an asset by supplier):
    // any partner is allowed, and history from before the head was tagged may have none.
    const analysis = a.partyMode === 'TAG' || a.type === 'INCOME' || a.type === 'EXPENSE';
    if (a.partyTypeId && !l.partyId && !(analysis && opts.history)) problems.push({ path: `lines.${l.i}.partyId`, message: `${a.code} ${a.name} ${analysis ? 'is tagged by business partner' : 'is a control account'}: name the party` });
    if (a.partyTypeId && !analysis && p && p.partyTypeId !== a.partyTypeId) problems.push({ path: `lines.${l.i}.partyId`, message: `${p.name} is not the kind of party ${a.name} takes` });
    if (!a.partyTypeId && l.partyId) problems.push({ path: `lines.${l.i}.partyId`, message: `${a.code} ${a.name} is not a control account and takes no party` });
  }
  const dr = cooked.reduce((s, l) => s + l.debit, 0), cr = cooked.reduce((s, l) => s + l.credit, 0);
  if (!problems.length && dr !== cr) problems.push({ path: 'lines', message: `Debits ${fromPaise(dr)} and credits ${fromPaise(cr)} differ by ${fromPaise(Math.abs(dr - cr))}` });
  if (problems.length) throw bad(problems[0].message, 'INVALID_VOUCHER', problems.slice(0, 20));
  return { lines: cooked, total: dr };
}

/** The series a product's voucher is numbered in: '' (shared) unless the company numbers per product. */
export function seriesFor(company: { seriesPerProduct: boolean }, product: string | null | undefined) {
  if (!company.seriesPerProduct || !product || product === 'manual' || product === 'ledger') return '';
  return product.toUpperCase();
}

async function nextNumber(tx: Tx, companyId: string, series: string, type: VoucherType, fy: string) {
  const r = await tx.insert(numberSeries).values({ companyId, series, type, financialYear: fy, last: 1 })
    .onConflictDoUpdate({ target: [numberSeries.companyId, numberSeries.series, numberSeries.type, numberSeries.financialYear], set: { last: sql`${numberSeries.last} + 1` } })
    .returning({ last: numberSeries.last });
  return `${series ? `${series}-` : ''}${type}-${fy}-${String(r[0].last).padStart(4, '0')}`;
}

export async function createVoucher(companyId: string, v: VoucherInput, actor?: string | null) {
  if (v.idempotencyKey) {
    const seen = await db.query.vouchers.findFirst({ where: and(eq(vouchers.companyId, companyId), eq(vouchers.idempotencyKey, v.idempotencyKey)) });
    if (seen) return { ...(await getVoucher(companyId, seen.id)), replayed: true };
  }
  const id = await db.transaction((tx) => insertVoucher(tx, companyId, v, actor)).catch(async (e) => {
    // Two copies of the same event racing: the unique key let one in; answer with it.
    if (v.idempotencyKey && isUniqueViolation(e, 'idempotency')) {
      const seen = await db.query.vouchers.findFirst({ where: and(eq(vouchers.companyId, companyId), eq(vouchers.idempotencyKey, v.idempotencyKey)) });
      if (seen) return seen.id;
    }
    throw e;
  });
  return { ...(await getVoucher(companyId, id)), replayed: false };
}

/**
 * The voucher itself, inside a caller's transaction (tax documents save their voucher with the document). Same checks
 * as `createVoucher`; `number` lets a GST document give its own legal number to the voucher it posts.
 */
export async function insertVoucher(tx: Tx, companyId: string, v: VoucherInput & { number?: string }, actor?: string | null) {
  if (!isDate(v.date)) throw new HttpError(400, 'Date must be YYYY-MM-DD', undefined, 'INVALID_DATE');
  if (!v.narration?.trim()) throw new HttpError(400, 'Give the voucher a narration', undefined, 'NARRATION');
  const company = await tx.query.companies.findFirst({ where: eq(companies.id, companyId) });
  if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  const fy = financialYear(v.date, company.fyStartMonth);
  await assertOpenYear(tx, companyId, fy);
  const { lines } = await checkLines(tx, companyId, v.lines);
  const number = v.post ? v.number ?? await nextNumber(tx, companyId, seriesFor(company, v.source?.product), v.type, fy) : null;
  const now = new Date();
  const [row] = await tx.insert(vouchers).values({
    companyId, number, type: v.type, financialYear: fy, date: v.date, narration: v.narration.trim(),
    status: v.post ? 'POSTED' : 'DRAFT', sourceProduct: v.source?.product ?? 'manual', sourceTenant: v.source?.tenant ?? null,
    sourceType: v.source?.type ?? null, sourceId: v.source?.id ?? null,
    idempotencyKey: v.idempotencyKey ?? null, createdBy: actor ?? null, postedBy: v.post ? actor ?? null : null, postedAt: v.post ? now : null,
  }).returning();
  await tx.insert(voucherLines).values(lines.map((l, n) => ({
    voucherId: row.id, lineNo: n + 1, accountId: l.accountId, partyId: l.partyId ?? null, debit: fromPaise(l.debit), credit: fromPaise(l.credit), narration: l.narration ?? null,
  })));
  await audit(tx, { companyId, entity: 'voucher', entityId: row.id, action: v.post ? 'CREATE_POSTED' : 'CREATE', actor, after: { ...row, lines: v.lines } });
  return row.id;
}

/** A draft changed before posting (same checks; the number stays). */
export async function updateDraft(companyId: string, id: string, v: Omit<VoucherInput, 'type' | 'post' | 'source' | 'idempotencyKey'>, actor?: string | null) {
  if (!isDate(v.date)) throw new HttpError(400, 'Date must be YYYY-MM-DD', undefined, 'INVALID_DATE');
  await db.transaction(async (tx) => {
    const before = await tx.query.vouchers.findFirst({ where: and(eq(vouchers.id, id), eq(vouchers.companyId, companyId)) });
    if (!before) throw new HttpError(404, 'Voucher not found', undefined, 'NOT_FOUND');
    if (before.status !== 'DRAFT') throw bad('Only a draft can be changed; cancel a posted voucher and enter it again', 'NOT_DRAFT');
    const company = (await tx.query.companies.findFirst({ where: eq(companies.id, companyId) }))!;
    const fy = financialYear(v.date, company.fyStartMonth);
    await assertOpenYear(tx, companyId, fy);
    const { lines } = await checkLines(tx, companyId, v.lines);
    await tx.update(vouchers).set({ date: v.date, financialYear: fy, narration: v.narration.trim(), updatedAt: new Date() }).where(eq(vouchers.id, id));
    await tx.delete(voucherLines).where(eq(voucherLines.voucherId, id));
    await tx.insert(voucherLines).values(lines.map((l, n) => ({ voucherId: id, lineNo: n + 1, accountId: l.accountId, partyId: l.partyId ?? null, debit: fromPaise(l.debit), credit: fromPaise(l.credit), narration: l.narration ?? null })));
    await audit(tx, { companyId, entity: 'voucher', entityId: id, action: 'UPDATE', actor, before, after: v });
  });
  return getVoucher(companyId, id);
}

export async function postVoucher(companyId: string, id: string, actor?: string | null) {
  await db.transaction(async (tx) => {
    const v = await tx.query.vouchers.findFirst({ where: and(eq(vouchers.id, id), eq(vouchers.companyId, companyId)) });
    if (!v) throw new HttpError(404, 'Voucher not found', undefined, 'NOT_FOUND');
    if (v.status !== 'DRAFT') throw bad(`Voucher ${v.number ?? ''} is ${v.status.toLowerCase()}, not a draft`, 'NOT_DRAFT');
    await assertOpenYear(tx, companyId, v.financialYear);
    const company = (await tx.query.companies.findFirst({ where: eq(companies.id, companyId) }))!;
    const number = await nextNumber(tx, companyId, seriesFor(company, v.sourceProduct), v.type, v.financialYear);
    await tx.update(vouchers).set({ number, status: 'POSTED', postedBy: actor ?? null, postedAt: new Date(), updatedAt: new Date() }).where(eq(vouchers.id, id));
    await audit(tx, { companyId, entity: 'voucher', entityId: id, action: 'POST', actor, before: { status: v.status }, after: { status: 'POSTED', number } });
  });
  return getVoucher(companyId, id);
}

/** Cancelling keeps the voucher and its number (never deleted); it stops counting in every report. */
export async function cancelVoucher(companyId: string, id: string, reason: string, actor?: string | null) {
  if (!reason?.trim()) throw new HttpError(400, 'Give a reason for cancelling', undefined, 'REASON');
  await db.transaction(async (tx) => {
    const v = await tx.query.vouchers.findFirst({ where: and(eq(vouchers.id, id), eq(vouchers.companyId, companyId)) });
    if (!v) throw new HttpError(404, 'Voucher not found', undefined, 'NOT_FOUND');
    if (v.status === 'CANCELLED') throw bad(`Voucher ${v.number ?? '(draft)'} is already cancelled`, 'ALREADY_CANCELLED');
    await assertOpenYear(tx, companyId, v.financialYear);
    await tx.update(vouchers).set({ status: 'CANCELLED', cancelledBy: actor ?? null, cancelledAt: new Date(), cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(vouchers.id, id));
    await audit(tx, { companyId, entity: 'voucher', entityId: id, action: 'CANCEL', actor, before: { status: v.status }, after: { status: 'CANCELLED', reason } });
  });
  return getVoucher(companyId, id);
}

/** Cancel whatever a product record posted (e.g. Gold cancelled a payment). */
export async function cancelBySource(companyId: string, source: { product: string; type: string; id: string }, reason: string, actor?: string | null) {
  const found = await db.select({ id: vouchers.id }).from(vouchers).where(and(
    eq(vouchers.companyId, companyId), eq(vouchers.sourceProduct, source.product), eq(vouchers.sourceType, source.type), eq(vouchers.sourceId, source.id),
    sql`${vouchers.status} <> 'CANCELLED'`,
  ));
  const out = [];
  for (const f of found) out.push(await cancelVoucher(companyId, f.id, reason, actor));
  return out;
}

export async function getVoucher(companyId: string, id: string) {
  const v = await db.query.vouchers.findFirst({ where: and(eq(vouchers.id, id), eq(vouchers.companyId, companyId)) });
  if (!v) throw new HttpError(404, 'Voucher not found', undefined, 'NOT_FOUND');
  const lines = await db.select({
    lineNo: voucherLines.lineNo, accountId: voucherLines.accountId, accountCode: accounts.code, accountName: accounts.name,
    partyId: voucherLines.partyId, partyName: parties.name, debit: voucherLines.debit, credit: voucherLines.credit, narration: voucherLines.narration,
  }).from(voucherLines).innerJoin(accounts, eq(accounts.id, voucherLines.accountId)).leftJoin(parties, eq(parties.id, voucherLines.partyId))
    .where(eq(voucherLines.voucherId, id)).orderBy(voucherLines.lineNo);
  const total = lines.reduce((s, l) => s + toPaise(l.debit), 0);
  return { ...v, total: fromPaise(total), lines };
}

export async function listVouchers(companyId: string, q: { from?: string; to?: string; type?: VoucherType; status?: 'DRAFT' | 'POSTED' | 'CANCELLED'; since?: Date; page: number; pageSize: number }) {
  const where = and(
    eq(vouchers.companyId, companyId),
    q.from ? gte(vouchers.date, q.from) : undefined, q.to ? lte(vouchers.date, q.to) : undefined,
    q.type ? eq(vouchers.type, q.type) : undefined, q.status ? eq(vouchers.status, q.status) : undefined,
    q.since ? gte(vouchers.updatedAt, q.since) : undefined,
  );
  const [rows, [{ n }]] = await Promise.all([
    db.select({
      id: vouchers.id, number: vouchers.number, type: vouchers.type, date: vouchers.date, narration: vouchers.narration, status: vouchers.status,
      sourceProduct: vouchers.sourceProduct, sourceType: vouchers.sourceType, sourceId: vouchers.sourceId,
      total: sql<string>`(select coalesce(sum(vl.debit), 0)::numeric(15,2)::text from voucher_lines vl where vl.voucher_id = "vouchers"."id")`,
      updatedAt: vouchers.updatedAt,
    }).from(vouchers).where(where).orderBy(desc(vouchers.date), desc(vouchers.number)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(vouchers).where(where),
  ]);
  return { rows, total: n };
}
