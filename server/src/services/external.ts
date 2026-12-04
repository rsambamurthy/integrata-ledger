/**
 * Vouchers that mirror a product's own records (Gold's journal entries after it switches over to Ledger).
 *
 * The product keeps its own record of each entry and tells Ledger what that entry now says — `PUT
 * /vouchers/external/:ref` with the whole entry — rather than sending one event per change. Ledger works out what
 * changed, so a missed or repeated message can never leave the books different from the product:
 * - nothing yet → the voucher is created (with the product's number when posted);
 * - same type, date, narration and lines → only the status moves (a draft is posted with its number, a voucher is
 *   cancelled), or nothing happens;
 * - different content → a draft is changed in place; a posted voucher is **never edited**: it is cancelled
 *   ("Changed in gold") and a new voucher takes its place, numbered `<number>-R2`, `-R3`… when the number is taken.
 * `POST /vouchers/external/:ref/cancel` is for a record the product deleted.
 *
 * Lines name accounts by code and business partners by the product's reference (`<product>:<partyKind>`), like the
 * migration. Until Ledger has its own screens the product decides what may be entered and when (its own closed-year
 * and approval rules), so the line checks run as for history: a closed year doesn't stop the mirror.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { HttpError, z } from '@integrata/server-kit';
import { db, schema, type Tx } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { financialYear } from '../lib/fy.js';
import { fromPaise, toPaise } from '../lib/money.js';
import { checkLines, type VoucherType } from './vouchers.js';

const { vouchers, voucherLines, accounts, parties, companies } = schema;

const Amount = z.union([z.string().regex(/^\d+(\.\d{1,2})?$/), z.number().nonnegative()]);
const PartyKind = z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/);

/** A line as products send it: account code and their own business-partner reference. */
export const ExternalLine = z.object({
  accountCode: z.string().max(20), partyRef: z.string().max(100).nullish(),
  debit: Amount.optional(), credit: Amount.optional(), narration: z.string().max(255).nullish(),
});

export const ExternalVoucher = z.object({
  partyKind: PartyKind.default('bp'),
  type: z.enum(['RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI']),
  date: z.iso.date(), narration: z.string().max(500).default(''),
  status: z.enum(['DRAFT', 'POSTED', 'CANCELLED']),
  /** The product's number; needed once posted. */
  number: z.string().max(36).nullish(),
  cancelReason: z.string().max(500).nullish(),
  source: z.object({ type: z.string().max(60).nullish(), id: z.string().max(100).nullish() }).nullish(),
  lines: z.array(ExternalLine).min(1).max(500),
});
export const ExternalRef = z.string().min(1).max(100);

const bad = (message: string, code: string, details?: unknown) => new HttpError(422, message, details, code);

/**
 * Account codes and partner references → Ledger ids. Anything Ledger doesn't have yet is listed in one 422
 * `NOT_IN_LEDGER` (details: `accounts`, `parties`), so the product can send its masters and try again.
 * Shared with the migration.
 */
export async function resolveLines(tx: Tx, companyId: string, product: string, partyKind: string, lines: z.infer<typeof ExternalLine>[]) {
  const codes = [...new Set(lines.map((l) => l.accountCode))];
  const refs = [...new Set(lines.map((l) => l.partyRef).filter(Boolean) as string[])];
  const accs = await tx.select({ id: accounts.id, code: accounts.code }).from(accounts).where(and(eq(accounts.companyId, companyId), inArray(accounts.code, codes)));
  const pts = refs.length ? await tx.select({ id: parties.id, ref: parties.externalRef }).from(parties)
    .where(and(eq(parties.companyId, companyId), eq(parties.externalSource, `${product}:${partyKind}`), inArray(parties.externalRef, refs))) : [];
  const missingAccounts = codes.filter((c) => !accs.some((a) => a.code === c));
  const missingParties = refs.filter((r) => !pts.some((p) => p.ref === r));
  return {
    missing: missingAccounts.length || missingParties.length ? { accounts: missingAccounts, parties: missingParties } : null,
    lines: lines.map((l) => ({
      accountId: accs.find((a) => a.code === l.accountCode)?.id ?? '', partyId: l.partyRef ? pts.find((p) => p.ref === l.partyRef)?.id ?? null : null,
      debit: l.debit, credit: l.credit, narration: l.narration ?? null,
    })),
  };
}

export const notInLedger = (m: { accounts: string[]; parties: string[] }) =>
  bad(`Not in Ledger yet: ${[...m.accounts.map((c) => `account ${c}`), ...m.parties.map((r) => `party ${r}`)].join(', ')}`, 'NOT_IN_LEDGER', m);

/** The newest voucher for a product record (the live one). */
async function current(tx: Tx, companyId: string, product: string, ref: string) {
  const [v] = await tx.select().from(vouchers)
    .where(and(eq(vouchers.companyId, companyId), eq(vouchers.sourceProduct, product), eq(vouchers.externalRef, ref)))
    .orderBy(desc(vouchers.createdAt)).limit(1);
  return v ?? null;
}

/** Serialises changes to one product record, so two messages about the same entry can't both create a voucher. */
const lock = (tx: Tx, companyId: string, product: string, ref: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${companyId}|${product}|${ref}`}))`);

type Cooked = { accountId: string; partyId?: string | null; debit: number; credit: number; narration?: string | null };
const sig = (ls: Cooked[]) => JSON.stringify(ls.map((l) => [l.accountId, l.partyId ?? null, l.debit, l.credit, (l.narration ?? '').trim()]));

export type ExternalResult = 'CREATED' | 'UNCHANGED' | 'POSTED' | 'UPDATED' | 'REPLACED' | 'CANCELLED' | 'ABSENT';

export async function syncExternal(companyId: string, product: string, ref: string, input: z.input<typeof ExternalVoucher>, actor: string, tenant?: string | null) {
  const b = ExternalVoucher.parse(input);
  if (b.status !== 'DRAFT' && !b.number) throw bad('A posted or cancelled voucher needs its number', 'NUMBER_REQUIRED');
  const company = await db.query.companies.findFirst({ where: eq(companies.id, companyId) });
  if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  const narration = b.narration.trim() || `${b.type} ${b.number ?? ''}`.trim();
  const fy = financialYear(b.date, company.fyStartMonth);

  return db.transaction(async (tx) => {
    await lock(tx, companyId, product, ref);
    const r = await resolveLines(tx, companyId, product, b.partyKind, b.lines);
    if (r.missing) throw notInLedger(r.missing);
    const { lines } = await checkLines(tx, companyId, r.lines, { history: true });
    const now = new Date();
    const cur = await current(tx, companyId, product, ref);

    const writeLines = async (voucherId: string) => {
      await tx.delete(voucherLines).where(eq(voucherLines.voucherId, voucherId));
      await tx.insert(voucherLines).values(lines.map((l, n) => ({
        voucherId, lineNo: n + 1, accountId: l.accountId, partyId: l.partyId ?? null, debit: fromPaise(l.debit), credit: fromPaise(l.credit), narration: l.narration ?? null,
      })));
    };
    /** The product's number, or `<number>-R<n>` when an earlier voucher for the entry already holds it. */
    const numberFor = async (revision: number, except?: string) => {
      if (b.status === 'DRAFT') return null;
      const taken = await tx.select({ id: vouchers.id }).from(vouchers).where(and(eq(vouchers.companyId, companyId), eq(vouchers.number, b.number!))).limit(1);
      return taken.length && taken[0].id !== except ? `${b.number}-R${revision}` : b.number!;
    };
    const create = async (revision: number) => {
      const number = await numberFor(revision);
      const [row] = await tx.insert(vouchers).values({
        companyId, number, type: b.type as VoucherType, financialYear: fy, date: b.date, narration, status: b.status,
        sourceProduct: product, sourceTenant: tenant ?? null, sourceType: b.source?.type ?? null, sourceId: b.source?.id ?? null,
        externalRef: ref, idempotencyKey: `${product}:external:${ref}:${revision}`, createdBy: actor,
        postedBy: b.status === 'DRAFT' ? null : actor, postedAt: b.status === 'DRAFT' ? null : now,
        cancelledBy: b.status === 'CANCELLED' ? actor : null, cancelledAt: b.status === 'CANCELLED' ? now : null,
        cancelReason: b.status === 'CANCELLED' ? b.cancelReason || `Cancelled in ${product}` : null,
      }).returning();
      await writeLines(row.id);
      return row;
    };
    const done = async (result: ExternalResult, v: { id: string; number: string | null; status: string }, before?: unknown) => {
      if (result !== 'UNCHANGED') await audit(tx, { companyId, entity: 'voucher', entityId: v.id, action: `EXTERNAL_${result}`, actor, before, after: { ref, number: v.number, status: v.status } });
      return { result, voucher: { id: v.id, number: v.number, status: v.status } };
    };

    if (!cur) return done('CREATED', await create(1));

    const old = await tx.select().from(voucherLines).where(eq(voucherLines.voucherId, cur.id)).orderBy(voucherLines.lineNo);
    const same = cur.type === b.type && cur.date === b.date && cur.narration === narration
      && sig(old.map((l) => ({ ...l, debit: toPaise(l.debit), credit: toPaise(l.credit) }))) === sig(lines);
    const revisions = async () => (await tx.select({ n: sql<number>`count(*)::int` }).from(vouchers)
      .where(and(eq(vouchers.companyId, companyId), eq(vouchers.sourceProduct, product), eq(vouchers.externalRef, ref))))[0].n;
    const cancel = (id: string, reason: string) => tx.update(vouchers)
      .set({ status: 'CANCELLED', cancelledBy: actor, cancelledAt: now, cancelReason: reason, updatedAt: now }).where(eq(vouchers.id, id));
    const before = { number: cur.number, status: cur.status };

    if (same) {
      if (cur.status === b.status) return done('UNCHANGED', cur);
      if (b.status === 'CANCELLED') {
        await cancel(cur.id, b.cancelReason || `Cancelled in ${product}`);
        return done('CANCELLED', { ...cur, status: 'CANCELLED' }, before);
      }
      if (cur.status === 'DRAFT' && b.status === 'POSTED') {
        const [row] = await tx.update(vouchers).set({ status: 'POSTED', number: await numberFor(await revisions(), cur.id), financialYear: fy, postedBy: actor, postedAt: now, updatedAt: now })
          .where(eq(vouchers.id, cur.id)).returning();
        return done('POSTED', row, before);
      }
    }
    if (cur.status === 'DRAFT') {
      // A draft is still the product's working copy: change it in place.
      const [row] = await tx.update(vouchers).set({
        type: b.type as VoucherType, date: b.date, financialYear: fy, narration, status: b.status, number: await numberFor(await revisions(), cur.id),
        postedBy: b.status === 'DRAFT' ? null : actor, postedAt: b.status === 'DRAFT' ? null : now,
        cancelledBy: b.status === 'CANCELLED' ? actor : null, cancelledAt: b.status === 'CANCELLED' ? now : null,
        cancelReason: b.status === 'CANCELLED' ? b.cancelReason || `Cancelled in ${product}` : null, updatedAt: now,
      }).where(eq(vouchers.id, cur.id)).returning();
      await writeLines(cur.id);
      return done('UPDATED', row, before);
    }
    // A posted voucher is never edited: cancel it and enter the entry as it now stands.
    if (cur.status === 'POSTED') await cancel(cur.id, `Changed in ${product}`);
    return done('REPLACED', await create((await revisions()) + 1), before);
  });
}

/** The product deleted its record: cancel the live voucher (nothing to do when there is none). */
export async function cancelExternal(companyId: string, product: string, ref: string, reason: string, actor: string) {
  return db.transaction(async (tx) => {
    await lock(tx, companyId, product, ref);
    const cur = await current(tx, companyId, product, ref);
    if (!cur || cur.status === 'CANCELLED') return { result: 'ABSENT' as ExternalResult, voucher: cur ? { id: cur.id, number: cur.number, status: cur.status } : null };
    await tx.update(vouchers).set({ status: 'CANCELLED', cancelledBy: actor, cancelledAt: new Date(), cancelReason: reason, updatedAt: new Date() }).where(eq(vouchers.id, cur.id));
    await audit(tx, { companyId, entity: 'voucher', entityId: cur.id, action: 'EXTERNAL_CANCELLED', actor, before: { status: cur.status }, after: { ref, status: 'CANCELLED', reason } });
    return { result: 'CANCELLED' as ExternalResult, voucher: { id: cur.id, number: cur.number, status: 'CANCELLED' } };
  });
}

/** The live voucher for a product record (used for a year's closing entry). */
export async function liveVoucherFor(tx: Tx, companyId: string, product: string, ref: string) {
  const [v] = await tx.select().from(vouchers)
    .where(and(eq(vouchers.companyId, companyId), eq(vouchers.sourceProduct, product), eq(vouchers.externalRef, ref), sql`${vouchers.status} <> 'CANCELLED'`))
    .orderBy(desc(vouchers.createdAt)).limit(1);
  return v ?? null;
}
