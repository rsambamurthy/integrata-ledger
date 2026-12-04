/** Companies (one set of books each), their chart of accounts and parties. */
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import { HttpError } from '@integrata/server-kit';
import { db, schema, type Tx } from '../db/index.js';
import { gstinProblem, isStateCode } from '../lib/gst.js';
import { audit } from '../lib/audit.js';
import { toPaise, fromPaise } from '../lib/money.js';
import { TEMPLATES } from './templates.js';

const { companies, accounts, partyTypes, parties, partyAddresses } = schema;

export interface NewCompany { name: string; legalName?: string | null; template: keyof typeof TEMPLATES; pan?: string | null; stateCode?: string | null; fyStartMonth?: number; integrataOrgId?: string | null }

export async function createCompany(input: NewCompany, actor?: string) {
  const t = TEMPLATES[input.template];
  if (!t) throw new HttpError(400, `Unknown chart template ${input.template}`, undefined, 'UNKNOWN_TEMPLATE');
  return db.transaction(async (tx) => {
    const [c] = await tx.insert(companies).values({
      name: input.name, legalName: input.legalName ?? null, kind: t.kind, pan: input.pan ?? null, stateCode: input.stateCode ?? null,
      fyStartMonth: input.fyStartMonth ?? 4, template: t.key, integrataOrgId: input.integrataOrgId ?? null,
    }).returning();
    const types = await tx.insert(partyTypes).values(t.partyTypes.map((p) => ({ companyId: c.id, name: p.name, side: p.side }))).returning();
    const typeId = (name?: string) => (name ? types.find((x) => x.name === name)!.id : null);
    await tx.insert(accounts).values(t.accounts.map((a, i) => ({
      companyId: c.id, code: a.code, name: a.name, type: a.type, subType: a.subType ?? null, isSystem: !!a.system,
      partyTypeId: typeId(a.control), scheduleIii: a.scheduleIii ?? null, sortOrder: i,
    })));
    await audit(tx, { companyId: c.id, entity: 'company', entityId: c.id, action: 'CREATE', actor, after: { name: c.name, template: t.key } });
    return c;
  });
}

export async function getCompany(id: string) {
  const c = await db.query.companies.findFirst({ where: eq(companies.id, id) });
  if (!c) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  return c;
}

/** The account the year-end close moves the surplus to (General Fund for associations, Retained Earnings for MSMEs). */
export async function surplusAccount(companyId: string) {
  const c = await getCompany(companyId);
  const code = TEMPLATES[c.template]?.surplusCode;
  return db.query.accounts.findFirst({ where: and(eq(accounts.companyId, companyId), eq(accounts.code, code ?? '')) });
}

// ── Accounts ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const listAccounts = (companyId: string) =>
  db.select().from(accounts).where(eq(accounts.companyId, companyId)).orderBy(asc(accounts.sortOrder), asc(accounts.code));

export interface AccountInput {
  code: string; name: string; type: 'ASSET' | 'LIABILITY' | 'INCOME' | 'EXPENSE' | 'EQUITY'; subType?: string | null; parentId?: string | null;
  isGroup?: boolean; partyTypeId?: string | null; partyMode?: 'CONTROL' | 'TAG'; openingBalance?: string | null; openingSide?: 'DEBIT' | 'CREDIT' | null; openingDate?: string | null;
  scheduleIii?: string | null;
}

async function checkAccountRefs(tx: Tx, companyId: string, a: Partial<AccountInput>) {
  if (a.parentId) {
    const p = await tx.query.accounts.findFirst({ where: and(eq(accounts.id, a.parentId), eq(accounts.companyId, companyId)) });
    if (!p) throw new HttpError(404, 'Parent account not found', undefined, 'NOT_FOUND');
    if (!p.isGroup) throw new HttpError(422, `${p.code} ${p.name} is not a group account`, undefined, 'PARENT_NOT_GROUP');
  }
  if (a.partyTypeId) {
    const t = await tx.query.partyTypes.findFirst({ where: and(eq(partyTypes.id, a.partyTypeId), eq(partyTypes.companyId, companyId)) });
    if (!t) throw new HttpError(404, 'Party type not found', undefined, 'NOT_FOUND');
  }
  if (a.openingBalance && toPaise(a.openingBalance) !== 0 && !a.openingSide) throw new HttpError(400, 'Say whether the opening balance is a debit or a credit', undefined, 'OPENING_SIDE');
}

export async function createAccount(companyId: string, a: AccountInput, actor?: string) {
  return db.transaction(async (tx) => {
    await checkAccountRefs(tx, companyId, a);
    const dup = await tx.query.accounts.findFirst({ where: and(eq(accounts.companyId, companyId), eq(accounts.code, a.code)) });
    if (dup) throw new HttpError(409, `Account code ${a.code} is already used by ${dup.name}`, undefined, 'DUPLICATE_CODE');
    const [row] = await tx.insert(accounts).values({ companyId, ...a, openingBalance: a.openingBalance ? fromPaise(toPaise(a.openingBalance)) : null }).returning();
    await audit(tx, { companyId, entity: 'account', entityId: row.id, action: 'CREATE', actor, after: row });
    return row;
  });
}

export async function updateAccount(companyId: string, id: string, a: Partial<AccountInput> & { isActive?: boolean }, actor?: string) {
  return db.transaction(async (tx) => {
    const before = await tx.query.accounts.findFirst({ where: and(eq(accounts.id, id), eq(accounts.companyId, companyId)) });
    if (!before) throw new HttpError(404, 'Account not found', undefined, 'NOT_FOUND');
    await checkAccountRefs(tx, companyId, a);
    const used = await tx.execute(sql`select 1 from voucher_lines where account_id = ${id} limit 1`);
    if (used.rows.length && ((a.type && a.type !== before.type) || (a.isGroup && !before.isGroup))) {
      throw new HttpError(422, 'This account already has vouchers: its type cannot change and it cannot become a group', undefined, 'ACCOUNT_IN_USE');
    }
    if (a.code && a.code !== before.code) {
      const dup = await tx.query.accounts.findFirst({ where: and(eq(accounts.companyId, companyId), eq(accounts.code, a.code)) });
      if (dup) throw new HttpError(409, `Account code ${a.code} is already used by ${dup.name}`, undefined, 'DUPLICATE_CODE');
    }
    const [row] = await tx.update(accounts).set({ ...a, openingBalance: a.openingBalance === undefined ? undefined : a.openingBalance ? fromPaise(toPaise(a.openingBalance)) : null, updatedAt: new Date() })
      .where(eq(accounts.id, id)).returning();
    await audit(tx, { companyId, entity: 'account', entityId: id, action: 'UPDATE', actor, before, after: row });
    return row;
  });
}

// ── Parties ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface AddressInput { label?: string; lines?: string | null; city?: string | null; pincode?: string | null; stateCode?: string | null; gstin?: string | null; isDefault?: boolean }
export interface PartyInput {
  code?: string; name: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BANK' | 'UNIT' | 'OTHER'; partyTypeId?: string | null; pan?: string | null;
  externalSource?: string | null; externalRef?: string | null; bankAccount?: string | null; ifsc?: string | null; upiVpa?: string | null; upiPayeeName?: string | null;
  openingBalance?: string | null; openingSide?: 'DEBIT' | 'CREDIT' | null; openingDate?: string | null; addresses?: AddressInput[];
}

const KIND_PREFIX: Record<PartyInput['kind'], string> = { CUSTOMER: 'CUS', SUPPLIER: 'SUP', BANK: 'BNK', UNIT: 'UNT', OTHER: 'OTH' };

async function nextPartyCode(tx: Tx, companyId: string, kind: PartyInput['kind']) {
  const prefix = KIND_PREFIX[kind];
  const r = await tx.execute(sql`select count(*)::int as n from parties where company_id = ${companyId} and code like ${prefix + '-%'}`);
  return `${prefix}-${String(Number((r.rows[0] as { n: number }).n) + 1).padStart(5, '0')}`;
}

function checkAddresses(list: AddressInput[] = []) {
  for (const a of list) {
    if (a.gstin) a.gstin = a.gstin.trim().toUpperCase();
    const wrong = a.gstin ? gstinProblem(a.gstin) : null;
    if (wrong) throw new HttpError(400, `${a.gstin}: ${wrong}`, undefined, 'INVALID_GSTIN');
    if (a.stateCode && !isStateCode(a.stateCode)) throw new HttpError(400, `${a.stateCode} is not a GST state code`, undefined, 'INVALID_STATE');
    if (a.gstin && a.stateCode && a.gstin.slice(0, 2) !== a.stateCode) throw new HttpError(400, `GSTIN ${a.gstin} belongs to state ${a.gstin.slice(0, 2)}, not ${a.stateCode}`, undefined, 'GSTIN_STATE');
  }
}

export async function createParty(companyId: string, p: PartyInput, actor?: string) {
  checkAddresses(p.addresses);
  return db.transaction(async (tx) => {
    if (p.partyTypeId && !(await tx.query.partyTypes.findFirst({ where: and(eq(partyTypes.id, p.partyTypeId), eq(partyTypes.companyId, companyId)) }))) {
      throw new HttpError(404, 'Party type not found', undefined, 'NOT_FOUND');
    }
    const code = p.code ?? (await nextPartyCode(tx, companyId, p.kind));
    const { addresses = [], ...rest } = p;
    const [row] = await tx.insert(parties).values({ companyId, ...rest, code, openingBalance: p.openingBalance ? fromPaise(toPaise(p.openingBalance)) : null })
      .onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, `Party code ${code} or its ${p.externalSource ?? ''} reference is already used`, undefined, 'DUPLICATE_PARTY');
    if (addresses.length) await tx.insert(partyAddresses).values(addresses.map((a, i) => ({ partyId: row.id, ...a, isDefault: a.isDefault ?? i === 0 })));
    await audit(tx, { companyId, entity: 'party', entityId: row.id, action: 'CREATE', actor, after: { ...row, addresses } });
    return row;
  });
}

/** A product's own record (Gold's flat, VendorGate's supplier) as a party: created once, then kept up to date. */
export async function upsertExternalParty(companyId: string, p: PartyInput & { externalSource: string; externalRef: string }, actor?: string) {
  const found = await db.query.parties.findFirst({ where: and(eq(parties.companyId, companyId), eq(parties.externalSource, p.externalSource), eq(parties.externalRef, p.externalRef)) });
  if (!found) return createParty(companyId, p, actor);
  checkAddresses(p.addresses);
  return db.transaction(async (tx) => {
    const { addresses, code: _code, ...rest } = p;
    const [row] = await tx.update(parties).set({ ...rest, openingBalance: p.openingBalance === undefined ? undefined : p.openingBalance ? fromPaise(toPaise(p.openingBalance)) : null, updatedAt: new Date() })
      .where(eq(parties.id, found.id)).returning();
    if (addresses) {
      await tx.delete(partyAddresses).where(eq(partyAddresses.partyId, found.id));
      if (addresses.length) await tx.insert(partyAddresses).values(addresses.map((a, i) => ({ partyId: found.id, ...a, isDefault: a.isDefault ?? i === 0 })));
    }
    await audit(tx, { companyId, entity: 'party', entityId: found.id, action: 'UPDATE', actor, before: found, after: row });
    return row;
  });
}

export async function listParties(companyId: string, q: { search?: string; kind?: string; page: number; pageSize: number }) {
  const where = and(
    eq(parties.companyId, companyId),
    q.kind ? eq(parties.kind, q.kind as PartyInput['kind']) : undefined,
    q.search ? or(ilike(parties.name, `%${q.search}%`), ilike(parties.code, `%${q.search}%`)) : undefined,
  );
  const [rows, [{ n }]] = await Promise.all([
    db.select().from(parties).where(where).orderBy(asc(parties.code)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(parties).where(where),
  ]);
  return { rows, total: n };
}

export async function getParty(companyId: string, id: string) {
  const p = await db.query.parties.findFirst({ where: and(eq(parties.id, id), eq(parties.companyId, companyId)) });
  if (!p) throw new HttpError(404, 'Party not found', undefined, 'NOT_FOUND');
  const addresses = await db.select().from(partyAddresses).where(eq(partyAddresses.partyId, id));
  return { ...p, addresses };
}
