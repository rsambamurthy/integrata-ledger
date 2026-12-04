/**
 * Bringing a company's existing books into Ledger from the product that kept them (first: SmartAppt Gold; the same
 * steps serve the ERP later). Order: accounts → parties → vouchers (in batches) → years → finish → compare.
 *
 * - Every step can be run again: accounts match by code, parties by the product's reference, vouchers by the product's
 *   entry id (`<product>:migration:<ref>`), years by financial year. A second run changes nothing it already has.
 * - Vouchers keep their **original numbers, dates and status** (posted, cancelled with its reason, drafts unnumbered),
 *   and go through the same line checks as any voucher — balanced, own accounts, a party on every control-account
 *   line — except that history may use accounts made inactive since. Closed years don't block the import.
 * - Opening balances typed on account or party records are **not** brought in as balances: the product's own trial
 *   balance may not count them (Gold leaves them out unless journalised), so importing them would make the books
 *   differ. They are listed back for the treasurer to confirm, and entered as a journal if they are real.
 * - `finish` moves each number series past the highest imported number, so new vouchers carry on from there.
 * - `compare` checks the product's own trial balance (and each party's balance) against Ledger's, to the paisa,
 *   before the product switches over.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { HttpError, z } from '@integrata/server-kit';
import { db, schema } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { financialYear } from '../lib/fy.js';
import { fromPaise, money, toPaise } from '../lib/money.js';
import { isUniqueViolation } from '../lib/pg.js';
import { checkLines } from './vouchers.js';
import { upsertExternalParty } from './companies.js';

const { accounts, partyTypes, parties, vouchers, voucherLines, yearCloses, numberSeries, companies } = schema;
const Amount = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^-?\d+(\.\d{1,2})?$/));
const Opening = z.object({ amount: Amount, side: z.enum(['DEBIT', 'CREDIT']), date: z.iso.date().nullish() }).nullish();

export const MigrationAccounts = z.object({
  accounts: z.array(z.object({
    code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(120),
    type: z.enum(['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY']), subType: z.string().max(60).nullish(),
    parentCode: z.string().max(20).nullish(), isGroup: z.boolean().default(false), isActive: z.boolean().default(true),
    /** Control account: the party type (by name) every line must name a party of. */
    partyType: z.object({ name: z.string().trim().min(1).max(100), side: z.enum(['RECEIVABLE', 'PAYABLE', 'BOTH']) }).nullish(),
    /** CONTROL: a sub-ledger (dues, vendors' dues, banks). TAG: a head that names a partner for analysis. Default:
     *  TAG for income / expense heads, CONTROL otherwise. */
    partyMode: z.enum(['CONTROL', 'TAG']).optional(),
    sortOrder: z.number().int().default(0), opening: Opening,
  })).min(1).max(2000),
});

export const MigrationParties = z.object({
  /** The product's record kind, e.g. `bp` for Gold's business partners: parties are keyed `<product>:<kind>` + ref. */
  kind: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/).default('bp'),
  parties: z.array(z.object({
    ref: z.string().min(1).max(100), code: z.string().max(20).nullish(), name: z.string().trim().min(1).max(255),
    kind: z.enum(['CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER']), partyType: z.string().max(100).nullish(),
    gstin: z.string().toUpperCase().nullish(), stateCode: z.string().regex(/^\d{2}$/).nullish(), pan: z.string().toUpperCase().nullish(),
    bankAccount: z.string().max(30).nullish(), ifsc: z.string().max(15).nullish(), upiVpa: z.string().max(100).nullish(), upiPayeeName: z.string().max(100).nullish(),
    isActive: z.boolean().default(true), opening: Opening,
  })).min(1).max(2000),
});

export const MigrationVouchers = z.object({
  partyKind: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/).default('bp'),
  vouchers: z.array(z.object({
    ref: z.string().min(1).max(100),
    number: z.string().max(40).nullish(),
    type: z.enum(['RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI']),
    date: z.iso.date(), narration: z.string().max(500).default(''),
    status: z.enum(['DRAFT', 'POSTED', 'CANCELLED']),
    cancelReason: z.string().max(500).nullish(),
    postedAt: z.iso.datetime({ offset: true }).nullish(), cancelledAt: z.iso.datetime({ offset: true }).nullish(),
    createdBy: z.string().max(100).nullish(), postedBy: z.string().max(100).nullish(), cancelledBy: z.string().max(100).nullish(),
    /** The product record the entry came from (Gold's dues bill, expense…), kept for cancel-by-source later. */
    source: z.object({ type: z.string().max(60).nullish(), id: z.string().max(100).nullish() }).nullish(),
    lines: z.array(z.object({ accountCode: z.string().max(20), partyRef: z.string().max(100).nullish(), debit: Amount.optional(), credit: Amount.optional(), narration: z.string().max(255).nullish() })).min(1).max(500),
  })).min(1).max(500),
});

export const MigrationYears = z.object({
  years: z.array(z.object({
    financialYear: z.string().regex(/^\d{4}-\d{2}$/), status: z.enum(['CLOSED', 'REOPENED']), netSurplus: Amount,
    /** The imported voucher that closed the year (its `ref`). */
    closingVoucherRef: z.string().max(100).nullish(), closedBy: z.string().max(100).nullish(), closedAt: z.iso.datetime({ offset: true }).nullish(),
  })).min(1).max(100),
});

export const MigrationCompare = z.object({
  asOf: z.iso.date(), from: z.iso.date().nullish(), partyKind: z.string().default('bp'),
  /** The product's own trial balance: total debits and credits per account code. */
  accounts: z.array(z.object({ code: z.string(), debit: Amount, credit: Amount })).max(5000),
  /** Optional: each party's balance in a control account (debit positive). */
  parties: z.array(z.object({ ref: z.string(), accountCode: z.string(), balance: Amount })).max(20000).default([]),
});

const key = (product: string, ref: string) => `${product}:migration:${ref}`;
const bad = (message: string, code: string, details?: unknown) => new HttpError(422, message, details, code);

// ── Accounts ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function importAccounts(companyId: string, input: z.input<typeof MigrationAccounts>, actor: string) {
  const b = MigrationAccounts.parse(input);
  return db.transaction(async (tx) => {
    const types = await tx.select().from(partyTypes).where(eq(partyTypes.companyId, companyId));
    const typeId = async (pt: { name: string; side: 'RECEIVABLE' | 'PAYABLE' | 'BOTH' }) => {
      const hit = types.find((t) => t.name.toLowerCase() === pt.name.toLowerCase());
      if (hit) return hit.id;
      const [row] = await tx.insert(partyTypes).values({ companyId, name: pt.name, side: pt.side }).returning();
      types.push(row);
      return row.id;
    };
    const existing = await tx.select().from(accounts).where(eq(accounts.companyId, companyId));
    let created = 0, updated = 0;
    const openings: { code: string; name: string; opening: unknown }[] = [];
    for (const a of b.accounts) {
      const partyMode = a.partyMode ?? (a.type === 'INCOME' || a.type === 'EXPENSE' ? 'TAG' : 'CONTROL');
      const values = { name: a.name, type: a.type, subType: a.subType ?? null, isGroup: a.isGroup, isActive: a.isActive, sortOrder: a.sortOrder, partyTypeId: a.partyType ? await typeId(a.partyType) : null, partyMode };
      const found = existing.find((x) => x.code === a.code);
      if (found) {
        await tx.update(accounts).set({ ...values, updatedAt: new Date() }).where(eq(accounts.id, found.id));
        updated++;
      } else {
        const [row] = await tx.insert(accounts).values({ companyId, code: a.code, ...values }).returning();
        existing.push(row);
        created++;
      }
      if (a.opening && toPaise(a.opening.amount) !== 0) openings.push({ code: a.code, name: a.name, opening: a.opening });
    }
    for (const a of b.accounts) {
      if (!a.parentCode) continue;
      const parent = existing.find((x) => x.code === a.parentCode);
      if (!parent) throw bad(`Account ${a.code}'s parent ${a.parentCode} is not in the chart`, 'INVALID_ACCOUNT');
      await tx.update(accounts).set({ parentId: parent.id }).where(and(eq(accounts.companyId, companyId), eq(accounts.code, a.code)));
    }
    await audit(tx, { companyId, entity: 'migration', entityId: 'accounts', action: 'IMPORT', actor, after: { created, updated } });
    return { created, updated, openingsNotImported: openings };
  });
}

// ── Parties ──────────────────────────────────────────────────────────────────────────────────────────────────────

export async function importParties(companyId: string, product: string, input: z.input<typeof MigrationParties>, actor: string) {
  const b = MigrationParties.parse(input);
  const types = await db.select().from(partyTypes).where(eq(partyTypes.companyId, companyId));
  const source = `${product}:${b.kind}`;
  let created = 0, updated = 0;
  const problems: { ref: string; message: string }[] = [];
  const openings: { ref: string; name: string; opening: unknown }[] = [];
  for (const p of b.parties) {
    const typeId = p.partyType ? types.find((t) => t.name.toLowerCase() === p.partyType!.toLowerCase())?.id : null;
    if (p.partyType && !typeId) { problems.push({ ref: p.ref, message: `Party type ${p.partyType} is not in the chart: import accounts first` }); continue; }
    const before = await db.query.parties.findFirst({ where: and(eq(parties.companyId, companyId), eq(parties.externalSource, source), eq(parties.externalRef, p.ref)) });
    const codeFree = p.code ? !(await db.query.parties.findFirst({ where: and(eq(parties.companyId, companyId), eq(parties.code, p.code)) })) : false;
    try {
      await upsertExternalParty(companyId, {
        externalSource: source, externalRef: p.ref, code: codeFree ? p.code! : undefined, name: p.name, kind: p.kind, partyTypeId: typeId ?? null,
        pan: p.pan ?? null, bankAccount: p.bankAccount ?? null, ifsc: p.ifsc ?? null, upiVpa: p.upiVpa ?? null, upiPayeeName: p.upiPayeeName ?? null,
        addresses: p.gstin || p.stateCode ? [{ gstin: p.gstin ?? null, stateCode: p.stateCode ?? (p.gstin ? p.gstin.slice(0, 2) : null) }] : undefined,
      }, actor);
      if (!p.isActive) await db.update(parties).set({ isActive: false }).where(and(eq(parties.companyId, companyId), eq(parties.externalSource, source), eq(parties.externalRef, p.ref)));
      if (before) updated++; else created++;
    } catch (e) {
      problems.push({ ref: p.ref, message: e instanceof Error ? e.message : String(e) });
    }
    if (p.opening && toPaise(p.opening.amount) !== 0) openings.push({ ref: p.ref, name: p.name, opening: p.opening });
  }
  return { created, updated, problems, openingsNotImported: openings };
}

// ── Vouchers ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function importVouchers(companyId: string, product: string, input: z.input<typeof MigrationVouchers>, actor: string) {
  const b = MigrationVouchers.parse(input);
  const company = await db.query.companies.findFirst({ where: eq(companies.id, companyId) });
  if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  const accs = await db.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.companyId, companyId));
  const refs = [...new Set(b.vouchers.flatMap((v) => v.lines.map((l) => l.partyRef)).filter(Boolean) as string[])];
  const pts = refs.length ? await db.select({ id: parties.id, ref: parties.externalRef }).from(parties)
    .where(and(eq(parties.companyId, companyId), eq(parties.externalSource, `${product}:${b.partyKind}`), inArray(parties.externalRef, refs))) : [];
  const already = await db.select({ k: vouchers.idempotencyKey }).from(vouchers)
    .where(and(eq(vouchers.companyId, companyId), inArray(vouchers.idempotencyKey, b.vouchers.map((v) => key(product, v.ref)))));
  const seen = new Set(already.map((x) => x.k));
  let imported = 0, skipped = 0;
  const problems: { ref: string; number?: string | null; message: string; details?: unknown }[] = [];

  for (const v of b.vouchers) {
    if (seen.has(key(product, v.ref))) { skipped++; continue; }
    const missing: string[] = [];
    const lines = v.lines.map((l) => {
      const accountId = accs.find((a) => a.code === l.accountCode)?.id;
      if (!accountId) missing.push(`account ${l.accountCode}`);
      const partyId = l.partyRef ? pts.find((p) => p.ref === l.partyRef)?.id : null;
      if (l.partyRef && !partyId) missing.push(`party ${l.partyRef}`);
      return { accountId: accountId ?? '', partyId: partyId ?? null, debit: l.debit, credit: l.credit, narration: l.narration ?? null };
    });
    if (missing.length) { problems.push({ ref: v.ref, number: v.number, message: `Not in Ledger yet: ${[...new Set(missing)].join(', ')}` }); continue; }
    if (v.status !== 'DRAFT' && !v.number) { problems.push({ ref: v.ref, message: 'A posted or cancelled voucher needs its number' }); continue; }
    try {
      await db.transaction(async (tx) => {
        const { lines: ok } = await checkLines(tx, companyId, lines, { history: true });
        const fy = financialYear(v.date, company.fyStartMonth);
        const [row] = await tx.insert(vouchers).values({
          companyId, number: v.status === 'DRAFT' ? null : v.number!, type: v.type, financialYear: fy, date: v.date,
          narration: v.narration.trim() || `${v.type} ${v.number ?? ''}`.trim(), status: v.status,
          sourceProduct: product, sourceType: v.source?.type ?? null, sourceId: v.source?.id ?? null,
          idempotencyKey: key(product, v.ref), createdBy: v.createdBy ?? actor,
          postedBy: v.status === 'DRAFT' ? null : v.postedBy ?? null, postedAt: v.status === 'DRAFT' ? null : v.postedAt ? new Date(v.postedAt) : new Date(`${v.date}T00:00:00Z`),
          cancelledBy: v.status === 'CANCELLED' ? v.cancelledBy ?? actor : null, cancelledAt: v.status === 'CANCELLED' ? (v.cancelledAt ? new Date(v.cancelledAt) : new Date()) : null,
          cancelReason: v.status === 'CANCELLED' ? v.cancelReason || 'Cancelled before migration' : null,
        }).returning();
        await tx.insert(voucherLines).values(ok.map((l, n) => ({
          voucherId: row.id, lineNo: n + 1, accountId: l.accountId, partyId: l.partyId ?? null, debit: fromPaise(l.debit), credit: fromPaise(l.credit), narration: l.narration ?? null,
        })));
      });
      imported++;
    } catch (e) {
      if (isUniqueViolation(e, 'idempotency')) { skipped++; continue; }
      const he = e as HttpError & { details?: unknown };
      problems.push({ ref: v.ref, number: v.number, message: isUniqueViolation(e) ? `Number ${v.number} is already used in Ledger` : he.message, details: he.details });
    }
  }
  await audit(db, { companyId, entity: 'migration', entityId: 'vouchers', action: 'IMPORT', actor, after: { imported, skipped, problems: problems.length } });
  return { imported, skipped, problems };
}

// ── Years, finish, status ────────────────────────────────────────────────────────────────────────────────────────

export async function importYears(companyId: string, product: string, input: z.input<typeof MigrationYears>, actor: string) {
  const b = MigrationYears.parse(input);
  const out = [];
  for (const y of b.years) {
    const closing = y.closingVoucherRef
      ? await db.query.vouchers.findFirst({ where: and(eq(vouchers.companyId, companyId), eq(vouchers.idempotencyKey, key(product, y.closingVoucherRef))) })
      : null;
    if (y.closingVoucherRef && !closing) throw bad(`The closing voucher of ${y.financialYear} (${y.closingVoucherRef}) is not imported yet`, 'INVALID_YEAR');
    const values = { status: y.status, netSurplus: fromPaise(toPaise(y.netSurplus)), closingVoucherId: closing?.id ?? null, closedBy: y.closedBy ?? actor, closedAt: y.closedAt ? new Date(y.closedAt) : new Date() };
    const [row] = await db.insert(yearCloses).values({ companyId, financialYear: y.financialYear, ...values })
      .onConflictDoUpdate({ target: [yearCloses.companyId, yearCloses.financialYear], set: values }).returning();
    out.push({ financialYear: row.financialYear, status: row.status });
  }
  await audit(db, { companyId, entity: 'migration', entityId: 'years', action: 'IMPORT', actor, after: out });
  return { years: out };
}

/** New vouchers carry on after the highest imported number of each type and year (numbers like RV-2025-26-0042). */
export async function finishMigration(companyId: string, product: string, actor: string) {
  const r = await db.execute(sql`
    select type::text as type, financial_year as fy, max((regexp_match(number, '-(\\d+)$'))[1]::int) as last
      from vouchers
     where company_id = ${companyId} and source_product = ${product} and number ~ ('^' || type::text || '-' || financial_year || '-\\d+$')
     group by type, financial_year`);
  const series = r.rows as { type: string; fy: string; last: number }[];
  for (const s of series) {
    await db.insert(numberSeries).values({ companyId, series: '', type: s.type as 'RV', financialYear: s.fy, last: s.last })
      .onConflictDoUpdate({ target: [numberSeries.companyId, numberSeries.series, numberSeries.type, numberSeries.financialYear], set: { last: sql`greatest(${numberSeries.last}, ${s.last})` } });
  }
  await audit(db, { companyId, entity: 'migration', entityId: 'finish', action: 'FINISH', actor, after: series });
  return { series };
}

export async function migrationStatus(companyId: string, product: string) {
  const v = await db.execute(sql`
    select status::text as status, count(*)::int as n from vouchers
     where company_id = ${companyId} and idempotency_key like ${`${product}:migration:%`} group by status`);
  const p = await db.execute(sql`select count(*)::int as n from parties where company_id = ${companyId} and external_source like ${`${product}:%`}`);
  const y = await db.select().from(yearCloses).where(eq(yearCloses.companyId, companyId));
  return {
    vouchers: Object.fromEntries((v.rows as { status: string; n: number }[]).map((x) => [x.status, x.n])),
    parties: (p.rows[0] as { n: number }).n,
    years: y.map((x) => ({ financialYear: x.financialYear, status: x.status })),
  };
}

// ── Compare ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The product's trial balance against Ledger's, to the paisa: total debits and credits of posted vouchers per account
 * (opening fields left out on both sides, as the migration doesn't carry them), and optionally each party's balance.
 */
export async function compareBooks(companyId: string, product: string, input: z.input<typeof MigrationCompare>) {
  const b = MigrationCompare.parse(input);
  const rows = await db.execute(sql`
    select a.code, coalesce(sum(l.debit), 0)::text as debit, coalesce(sum(l.credit), 0)::text as credit
      from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id
     where v.company_id = ${companyId} and v.status = 'POSTED' and v.date <= ${b.asOf}
       ${b.from ? sql`and v.date >= ${b.from}` : sql``}
     group by a.code`);
  const ours = new Map((rows.rows as { code: string; debit: string; credit: string }[]).map((r) => [r.code, { debit: toPaise(r.debit), credit: toPaise(r.credit) }]));
  const theirs = new Map(b.accounts.map((a) => [a.code, { debit: toPaise(a.debit), credit: toPaise(a.credit) }]));
  const accountDiffs = [...new Set([...ours.keys(), ...theirs.keys()])].sort().flatMap((code) => {
    const o = ours.get(code) ?? { debit: 0, credit: 0 }, t = theirs.get(code) ?? { debit: 0, credit: 0 };
    if (o.debit === t.debit && o.credit === t.credit) return [];
    return [{ code, product: { debit: money(t.debit), credit: money(t.credit) }, ledger: { debit: money(o.debit), credit: money(o.credit) }, difference: money((o.debit - o.credit) - (t.debit - t.credit)) }];
  });

  let partyDiffs: object[] = [];
  if (b.parties.length) {
    const pr = await db.execute(sql`
      select p.external_ref as ref, a.code, coalesce(sum(l.debit - l.credit), 0)::text as balance
        from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id join parties p on p.id = l.party_id
       where v.company_id = ${companyId} and v.status = 'POSTED' and v.date <= ${b.asOf} and p.external_source = ${`${product}:${b.partyKind}`}
         ${b.from ? sql`and v.date >= ${b.from}` : sql``}
       group by p.external_ref, a.code`);
    const pm = new Map((pr.rows as { ref: string; code: string; balance: string }[]).map((r) => [`${r.ref}|${r.code}`, toPaise(r.balance)]));
    const given = new Set<string>();
    partyDiffs = b.parties.flatMap((p) => {
      const k = `${p.ref}|${p.accountCode}`; given.add(k);
      const o = pm.get(k) ?? 0, t = toPaise(p.balance);
      return o === t ? [] : [{ ref: p.ref, accountCode: p.accountCode, product: money(t), ledger: money(o), difference: money(o - t) }];
    });
    for (const [k, o] of pm) if (!given.has(k) && o !== 0) { const [ref, accountCode] = k.split('|'); partyDiffs.push({ ref, accountCode, product: money(0), ledger: money(o), difference: money(o) }); }
  }
  const total = (m: Map<string, { debit: number; credit: number }>) => [...m.values()].reduce((s, x) => ({ debit: s.debit + x.debit, credit: s.credit + x.credit }), { debit: 0, credit: 0 });
  const to = total(ours), tt = total(theirs);
  return {
    asOf: b.asOf, from: b.from ?? null,
    matches: accountDiffs.length === 0 && partyDiffs.length === 0,
    totals: { product: { debit: money(tt.debit), credit: money(tt.credit) }, ledger: { debit: money(to.debit), credit: money(to.credit) } },
    accountDiffs, partyDiffs: partyDiffs.slice(0, 500), partyDiffCount: partyDiffs.length,
  };
}

