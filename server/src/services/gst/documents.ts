/**
 * GST documents: sales and purchase invoices, credit and debit notes. `createTaxDocument` is the one way in, for
 * every product and screen. In one transaction it:
 * 1. checks the document (registration in force, party, place of supply, number, lines);
 * 2. works out each line's tax in paise (associations: the Circular 109 rule decides each maintenance line);
 * 3. copies onto the document everything a return will read (party name / GSTIN / state, HSN, rates, split);
 * 4. posts its voucher through `insertVoucher` — the same checks as every other entry — and links the two.
 *
 * Voucher lines (sign reversed for credit notes):
 * - sale:     Dr party (total)            Cr income (taxable)   Cr output CGST / SGST / IGST / cess
 * - purchase: Dr expense (taxable, + tax with no credit)   Dr input tax (eligible)   Cr party (total)
 * - purchase under reverse charge: the party is owed the taxable value only; the tax is Cr to reverse-charge payable.
 * - sale under reverse charge (the buyer pays the tax): the tax is reported in GSTR-1 but not charged or posted.
 * - zero-rated without payment (LUT / bond): rate kept for the return, tax nil.
 */
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { HttpError, z } from '@integrata/server-kit';
import { db, schema, type Tx } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import { isUniqueViolation } from '../../lib/pg.js';
import { financialYear, isDate } from '../../lib/fy.js';
import { docNumberProblem, fyShort, gstinProblem, isInterState, isStateCode, splitTax, stateOfGstin, taxOn } from '../../lib/gst.js';
import { decideMemberCharge } from '../../lib/associationGst.js';
import { fromPaise, money, toPaise } from '../../lib/money.js';
import { cancelVoucher, insertVoucher, type LineInput, type VoucherType } from '../vouchers.js';
import { settingsOf } from '../settings.js';
import { TEMPLATES, type GstCodes } from '../templates.js';

const { taxDocuments, taxDocumentLines, gstRegistrations, parties, partyAddresses, accounts, numberSeries, companies } = schema;

const Amount = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,2})?$/, { error: 'An amount like 1234.50' }));
const Rate = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,2}(\.\d{1,2})?$/, { error: 'A rate like 18 or 0.25' }));

export const TaxDocumentLine = z.object({
  description: z.string().trim().min(1).max(300),
  hsnSac: z.string().regex(/^\d{4,8}$/, { error: 'HSN / SAC is 4 to 8 digits' }).nullish(),
  uom: z.string().max(10).nullish(),
  quantity: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d+(\.\d{1,3})?$/)).nullish(),
  taxability: z.enum(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST', 'NOT_SUPPLY']).default('TAXABLE'),
  rate: Rate.default('0'),
  cessRate: Rate.default('0'),
  taxableValue: Amount,
  accountId: z.uuid(),
  itcEligible: z.boolean().default(true),
  /** Associations: maintenance for one apartment over `months` months — Ledger decides exempt or 18% (Circular 109). */
  memberCharge: z.object({ months: z.number().int().min(1).max(12) }).nullish(),
});

export const TaxDocumentBody = z.object({
  gstin: z.string().toUpperCase().nullish(),
  direction: z.enum(['SALE', 'PURCHASE']),
  kind: z.enum(['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE']).default('INVOICE'),
  number: z.string().trim().nullish(),
  date: z.iso.date(),
  partyId: z.uuid(),
  /** The party's GSTIN to use when it has several (else its default address). */
  partyGstin: z.string().toUpperCase().nullish(),
  placeOfSupply: z.string().regex(/^\d{2}$/).nullish(),
  supplyType: z.enum(['REGULAR', 'EXPORT_WPAY', 'EXPORT_WOPAY', 'SEZ_WPAY', 'SEZ_WOPAY']).default('REGULAR'),
  reverseCharge: z.boolean().default(false),
  original: z.object({ number: z.string().trim().min(1).max(16), date: z.iso.date() }).nullish(),
  exportDetails: z.object({ shippingBillNumber: z.string().max(20).nullish(), shippingBillDate: z.iso.date().nullish(), portCode: z.string().max(6).nullish() }).nullish(),
  /** The party's account when it isn't its type's control account. */
  partyAccountId: z.uuid().nullish(),
  narration: z.string().max(500).nullish(),
  /** Your record this document came from (API): kept on the document and its voucher. */
  source: z.object({ type: z.string().max(60).nullish(), id: z.string().max(100).nullish() }).nullish(),
  lines: z.array(TaxDocumentLine).min(1).max(500),
});
export type TaxDocumentInput = z.input<typeof TaxDocumentBody>;

const bad = (message: string, code: string, details?: unknown) => new HttpError(422, message, details, code);
const VOUCHER_TYPE: Record<string, VoucherType> = { 'SALE:INVOICE': 'SI', 'SALE:CREDIT_NOTE': 'CN', 'SALE:DEBIT_NOTE': 'DN', 'PURCHASE:INVOICE': 'PI', 'PURCHASE:CREDIT_NOTE': 'CN', 'PURCHASE:DEBIT_NOTE': 'DN' };
const KIND_LETTER = { INVOICE: 'I', CREDIT_NOTE: 'C', DEBIT_NOTE: 'D' } as const;

// ── Registrations ────────────────────────────────────────────────────────────────────────────────────────────────

export const RegistrationBody = z.object({
  gstin: z.string().trim().toUpperCase(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,3}$/, { error: 'Two or three letters, e.g. TN' }).nullish(),
  name: z.string().trim().min(2).max(100),
  address: z.string().max(500).nullish(),
  registeredFrom: z.iso.date(),
  cancelledFrom: z.iso.date().nullish(),
});

export async function addRegistration(companyId: string, input: z.input<typeof RegistrationBody>, actor?: string | null) {
  const b = RegistrationBody.parse(input);
  const wrong = gstinProblem(b.gstin);
  if (wrong) throw new HttpError(400, `${b.gstin}: ${wrong}`, undefined, 'INVALID_GSTIN');
  const company = await db.query.companies.findFirst({ where: eq(companies.id, companyId) });
  if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
  if (company.pan && b.gstin.slice(2, 12) !== company.pan) throw bad(`${b.gstin} is not for this company's PAN ${company.pan}`, 'GSTIN_PAN');
  const stateCode = stateOfGstin(b.gstin);
  const code = b.code ?? `S${stateCode}`.slice(0, 3);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(gstRegistrations).values({ companyId, gstin: b.gstin, stateCode, code, name: b.name, address: b.address ?? null, registeredFrom: b.registeredFrom, cancelledFrom: b.cancelledFrom ?? null })
      .returning().catch((e) => { throw isUniqueViolation(e) ? bad('This GSTIN or code is already registered for the company', 'DUPLICATE') : e; });
    await audit(tx, { companyId, entity: 'gst_registration', entityId: row.id, action: 'CREATE', actor, after: row });
    return row;
  });
}

export const listRegistrations = (companyId: string) =>
  db.select().from(gstRegistrations).where(eq(gstRegistrations.companyId, companyId)).orderBy(asc(gstRegistrations.code));

async function registrationFor(tx: Tx, companyId: string, gstin: string | null | undefined, date: string) {
  const regs = await tx.select().from(gstRegistrations).where(eq(gstRegistrations.companyId, companyId));
  const live = regs.filter((r) => r.registeredFrom <= date && (!r.cancelledFrom || r.cancelledFrom > date));
  if (gstin) {
    const r = regs.find((x) => x.gstin === gstin);
    if (!r) throw bad(`${gstin} is not one of this company's GST registrations`, 'NO_REGISTRATION');
    if (!live.includes(r)) throw bad(`${gstin} was not in force on ${date}`, 'REGISTRATION_NOT_IN_FORCE');
    return r;
  }
  if (live.length === 1) return live[0];
  throw bad(live.length ? 'The company has several GSTINs: say which one this document is for' : `The company had no GST registration in force on ${date}`, live.length ? 'GSTIN_NEEDED' : 'NOT_REGISTERED');
}

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Our next outward number for a registration, kind and year: TNI/2627/00001 (15 characters at most). */
async function nextDocNumber(tx: Tx, companyId: string, reg: { code: string }, kind: keyof typeof KIND_LETTER, fy: string) {
  const type = kind === 'INVOICE' ? 'SI' : kind === 'CREDIT_NOTE' ? 'CN' : 'DN';
  const r = await tx.insert(numberSeries).values({ companyId, series: `GST:${reg.code}`, type, financialYear: fy, last: 1 })
    .onConflictDoUpdate({ target: [numberSeries.companyId, numberSeries.series, numberSeries.type, numberSeries.financialYear], set: { last: sql`${numberSeries.last} + 1` } })
    .returning({ last: numberSeries.last });
  if (r[0].last > 99999) throw bad(`Series ${reg.code}${KIND_LETTER[kind]} has run out of numbers for ${fy}`, 'SERIES_FULL');
  return `${reg.code}${KIND_LETTER[kind]}/${fyShort(fy)}/${String(r[0].last).padStart(5, '0')}`;
}

// ── Accounts ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function gstAccounts(tx: Tx, companyId: string, template: string) {
  const codes: GstCodes | undefined = TEMPLATES[template]?.gst;
  if (!codes) throw bad('This company has no GST accounts set', 'NO_GST_ACCOUNTS');
  const all = await tx.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.companyId, companyId));
  const id = (code?: string) => (code ? all.find((a) => a.code === code)?.id ?? null : null);
  const heads = (h: GstCodes['output']) => ({ cgst: id(h.cgst), sgst: id(h.sgst), igst: id(h.igst), cess: id(h.cess) });
  return { output: heads(codes.output), input: heads(codes.input), reverseCharge: heads(codes.reverseCharge) };
}

// ── Create ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Heads = { cgst: number; sgst: number; igst: number; cess: number };
const HEADS = ['cgst', 'sgst', 'igst', 'cess'] as const;

export async function createTaxDocument(companyId: string, input: TaxDocumentInput, opts: { actor?: string | null; source?: { product: string; tenant?: string | null; type?: string | null; id?: string | null }; idempotencyKey?: string | null } = {}) {
  const b = TaxDocumentBody.parse(input);
  if (opts.idempotencyKey) {
    const seen = await db.query.taxDocuments.findFirst({ where: and(eq(taxDocuments.companyId, companyId), eq(taxDocuments.idempotencyKey, opts.idempotencyKey)) });
    if (seen) return { ...(await getTaxDocument(companyId, seen.id)), replayed: true };
  }
  const id = await db.transaction(async (tx) => {
    const company = (await tx.query.companies.findFirst({ where: eq(companies.id, companyId) }))!;
    if (!company) throw new HttpError(404, 'Company not found', undefined, 'NOT_FOUND');
    const problems: { path: string; message: string }[] = [];
    const fy = financialYear(b.date, company.fyStartMonth);
    const reg = await registrationFor(tx, companyId, b.gstin, b.date);

    // The party, and which of its GSTINs / addresses this document is for.
    const party = await tx.query.parties.findFirst({ where: and(eq(parties.id, b.partyId), eq(parties.companyId, companyId)) });
    if (!party) throw bad('Party not found in this company', 'INVALID_DOCUMENT', [{ path: 'partyId', message: 'Party not found in this company' }]);
    const addresses = await tx.select().from(partyAddresses).where(eq(partyAddresses.partyId, party.id));
    const address = b.partyGstin ? addresses.find((a) => a.gstin === b.partyGstin) : addresses.find((a) => a.isDefault && a.gstin) ?? addresses.find((a) => a.gstin) ?? addresses.find((a) => a.isDefault) ?? addresses[0];
    if (b.partyGstin && !address) problems.push({ path: 'partyGstin', message: `${b.partyGstin} is not on ${party.name}'s addresses` });
    const partyGstin = address?.gstin ?? null;
    const partyState = partyGstin ? stateOfGstin(partyGstin) : address?.stateCode ?? null;

    // Place of supply: never guessed. Exports go to 96; otherwise the party's state for sales, our state for purchases.
    const exportish = b.supplyType.startsWith('EXPORT');
    const pos = b.placeOfSupply ?? (exportish ? '96' : b.direction === 'SALE' ? partyState : reg.stateCode);
    if (!pos) problems.push({ path: 'placeOfSupply', message: `Give the place of supply: ${party.name} has no state on file` });
    else if (!isStateCode(pos)) problems.push({ path: 'placeOfSupply', message: `${pos} is not a GST state code` });
    const supplierState = b.direction === 'SALE' ? reg.stateCode : partyState;
    if (b.direction === 'PURCHASE' && !supplierState) problems.push({ path: 'partyId', message: `${party.name} has no state or GSTIN: the supplier's state decides CGST + SGST or IGST` });
    if (b.supplyType.startsWith('SEZ') && !partyGstin && b.direction === 'SALE') problems.push({ path: 'supplyType', message: 'A supply to an SEZ needs the SEZ unit\'s GSTIN' });
    if (b.kind !== 'INVOICE' && !b.original) problems.push({ path: 'original', message: 'A credit or debit note names the invoice it changes' });

    // Number: ours for sales (given by Ledger unless the product brings one), the supplier's for purchases.
    let number = b.number ?? null;
    if (b.direction === 'PURCHASE' && !number) problems.push({ path: 'number', message: "Give the supplier's document number" });
    if (number) { const w = docNumberProblem(number); if (w) problems.push({ path: 'number', message: w }); }

    // Lines: accounts belong to the company; tax by line; associations' maintenance by the Circular 109 rule.
    const accIds = [...new Set(b.lines.map((l) => l.accountId))];
    const accs = await tx.select().from(accounts).where(and(eq(accounts.companyId, companyId), inArray(accounts.id, accIds)));
    const settings = await settingsOf(companyId);
    const inter = pos && supplierState ? isInterState(supplierState, pos, b.supplyType) : false;
    const zeroRatedNoTax = b.supplyType === 'EXPORT_WOPAY' || b.supplyType === 'SEZ_WOPAY';
    const lines = b.lines.map((l, i) => {
      const acc = accs.find((a) => a.id === l.accountId);
      if (!acc) problems.push({ path: `lines.${i}.accountId`, message: 'Account not found in this company' });
      else if (acc.partyTypeId) problems.push({ path: `lines.${i}.accountId`, message: `${acc.code} ${acc.name} is a party's account; lines go to income, expense or asset accounts` });
      let taxability = l.taxability, rate = l.rate, rule: string | null = null;
      const taxable = toPaise(l.taxableValue);
      if (l.memberCharge) {
        if (company.kind !== 'ASSOCIATION') problems.push({ path: `lines.${i}.memberCharge`, message: 'Member charges are for associations' });
        else {
          const d = decideMemberCharge(settings, { maintenancePaise: taxable, months: l.memberCharge.months, date: b.date });
          taxability = d.taxability; rate = d.rate; rule = d.rule;
        }
      }
      if (taxability !== 'TAXABLE' && Number(rate) !== 0) problems.push({ path: `lines.${i}.rate`, message: `A ${taxability.toLowerCase().replace('_', ' ')} line has no tax rate` });
      if (taxability === 'NOT_SUPPLY') rule = rule ?? 'Collected for another (pure agent): not a supply, left out of returns';
      const tax = taxability === 'TAXABLE' && !zeroRatedNoTax ? taxOn(taxable, rate) : 0;
      const cess = taxability === 'TAXABLE' && !zeroRatedNoTax ? taxOn(taxable, l.cessRate) : 0;
      const split = splitTax(tax, inter);
      return { ...l, taxability, rate, rule, taxable, ...split, cess, i };
    });
    if (problems.length) throw bad(problems[0].message, 'INVALID_DOCUMENT', problems.slice(0, 20));

    const sum = (k: 'taxable' | keyof Heads) => lines.reduce((s, l) => s + l[k], 0);
    const tot = { taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), cess: sum('cess') };
    const taxTotal = tot.cgst + tot.sgst + tot.igst + tot.cess;
    // What the party pays: under reverse charge the buyer pays the tax to the government, not to the supplier.
    const partyTotal = tot.taxable + (b.reverseCharge ? 0 : taxTotal);

    // The voucher.
    const g = await gstAccounts(tx, companyId, company.template);
    const partyAccount = b.partyAccountId
      ? await tx.query.accounts.findFirst({ where: and(eq(accounts.id, b.partyAccountId), eq(accounts.companyId, companyId)) })
      : party.partyTypeId ? await tx.query.accounts.findFirst({ where: and(eq(accounts.companyId, companyId), eq(accounts.partyTypeId, party.partyTypeId), eq(accounts.isActive, true), eq(accounts.isGroup, false)) }) : null;
    if (!partyAccount) throw bad(`${party.name} has no account to post to: give its type a control account or send partyAccountId`, 'NO_PARTY_ACCOUNT');
    const sign = b.kind === 'CREDIT_NOTE' ? -1 : 1;
    const vl: LineInput[] = [];
    const put = (accountId: string | null, paise: number, side: 'D' | 'C', partyId?: string | null, what = '') => {
      if (!paise) return;
      if (!accountId) throw bad(`The company has no ${what} account for this document`, 'NO_GST_ACCOUNTS');
      const s = (side === 'D') === (sign > 0) ? 'debit' : 'credit';
      vl.push({ accountId, partyId: partyId ?? null, [s]: fromPaise(paise) });
    };
    const partyLineParty = partyAccount.partyTypeId ? party.id : null;
    if (b.direction === 'SALE') {
      put(partyAccount.id, partyTotal, 'D', partyLineParty);
      for (const l of lines) put(l.accountId, l.taxable, 'C');
      if (!b.reverseCharge) for (const h of HEADS) put(g.output[h], tot[h], 'C', null, `output ${h.toUpperCase()}`);
    } else {
      for (const l of lines) {
        const own = l.cgst + l.sgst + l.igst + l.cess;
        put(l.accountId, l.taxable + (l.itcEligible ? 0 : own), 'D');
      }
      const eligible = (h: keyof Heads) => lines.filter((l) => l.itcEligible).reduce((s, l) => s + l[h], 0);
      for (const h of HEADS) put(g.input[h], eligible(h), 'D', null, `input ${h.toUpperCase()}`);
      if (b.reverseCharge) for (const h of HEADS) put(g.reverseCharge[h], tot[h], 'C', null, `reverse charge ${h.toUpperCase()} payable`);
      put(partyAccount.id, partyTotal, 'C', partyLineParty);
    }
    if (vl.length < 2) throw bad('A document with no value posts nothing', 'INVALID_DOCUMENT');

    if (b.direction === 'SALE' && !number) number = await nextDocNumber(tx, companyId, reg, b.kind, fy);
    const type = VOUCHER_TYPE[`${b.direction}:${b.kind}`];
    const label = { INVOICE: 'Invoice', CREDIT_NOTE: 'Credit note', DEBIT_NOTE: 'Debit note' }[b.kind];
    const voucherId = await insertVoucher(tx, companyId, {
      type, date: b.date, post: true, lines: vl,
      narration: b.narration?.trim() || `${b.direction === 'SALE' ? label : `Supplier ${label.toLowerCase()}`} ${number} — ${party.name}`,
      number: b.direction === 'SALE' ? number! : undefined,
      source: opts.source ?? { product: 'manual' },
    }, opts.actor).catch((e) => { throw isUniqueViolation(e, 'vouchers_company_number') ? new HttpError(409, `Number ${number} is already used in the books`, undefined, 'DUPLICATE_NUMBER') : e; });

    const [doc] = await tx.insert(taxDocuments).values({
      companyId, registrationId: reg.id, direction: b.direction, kind: b.kind, number: number!, date: b.date, financialYear: fy,
      ourGstin: reg.gstin, ourStateCode: reg.stateCode, partyId: party.id, partyName: party.name, partyGstin, partyStateCode: partyState,
      placeOfSupply: pos!, supplyType: b.supplyType, reverseCharge: b.reverseCharge, originalNumber: b.original?.number ?? null, originalDate: b.original?.date ?? null,
      exportDetails: b.exportDetails ?? null, taxableValue: fromPaise(tot.taxable), cgst: fromPaise(tot.cgst), sgst: fromPaise(tot.sgst), igst: fromPaise(tot.igst), cess: fromPaise(tot.cess),
      total: fromPaise(tot.taxable + taxTotal), voucherId,
      sourceProduct: opts.source?.product ?? 'manual', sourceTenant: opts.source?.tenant ?? null, sourceType: opts.source?.type ?? null, sourceId: opts.source?.id ?? null,
      idempotencyKey: opts.idempotencyKey ?? null,
    }).returning().catch((e) => {
      if (isUniqueViolation(e, 'idempotency')) throw e;
      throw isUniqueViolation(e) ? new HttpError(409, b.direction === 'SALE' ? `Number ${number} is already used for ${reg.gstin} in ${fy}` : `${party.name}'s ${label.toLowerCase()} ${number} is already entered for ${fy}`, undefined, 'DUPLICATE_NUMBER') : e;
    });
    await tx.insert(taxDocumentLines).values(lines.map((l, n) => ({
      documentId: doc.id, lineNo: n + 1, description: l.description, hsnSac: l.hsnSac ?? null, uom: l.uom ?? null, quantity: l.quantity ?? null,
      taxability: l.taxability, rate: l.rate, cessRate: l.cessRate, taxableValue: fromPaise(l.taxable),
      cgst: fromPaise(l.cgst), sgst: fromPaise(l.sgst), igst: fromPaise(l.igst), cess: fromPaise(l.cess), accountId: l.accountId, itcEligible: l.itcEligible, rule: l.rule,
    })));
    await audit(tx, { companyId, entity: 'tax_document', entityId: doc.id, action: 'CREATE', actor: opts.actor, after: { ...doc, lines: b.lines } });
    return doc.id;
  }).catch(async (e) => {
    if (opts.idempotencyKey && isUniqueViolation(e, 'idempotency')) {
      const seen = await db.query.taxDocuments.findFirst({ where: and(eq(taxDocuments.companyId, companyId), eq(taxDocuments.idempotencyKey, opts.idempotencyKey)) });
      if (seen) return seen.id;
    }
    throw e;
  });
  return { ...(await getTaxDocument(companyId, id)), replayed: false };
}

// ── Read and cancel ──────────────────────────────────────────────────────────────────────────────────────────────

const m = (v: string) => money(toPaise(v));
const amounts = (r: { taxableValue: string; cgst: string; sgst: string; igst: string; cess: string }) => ({
  taxableValue: m(r.taxableValue), cgst: m(r.cgst), sgst: m(r.sgst), igst: m(r.igst), cess: m(r.cess),
});

export async function getTaxDocument(companyId: string, id: string) {
  const d = await db.query.taxDocuments.findFirst({ where: and(eq(taxDocuments.id, id), eq(taxDocuments.companyId, companyId)) });
  if (!d) throw new HttpError(404, 'Document not found', undefined, 'NOT_FOUND');
  const lines = await db.select().from(taxDocumentLines).where(eq(taxDocumentLines.documentId, id)).orderBy(asc(taxDocumentLines.lineNo));
  return {
    ...d, ...amounts(d), total: m(d.total),
    lines: lines.map((l) => ({ ...l, ...amounts(l) })),
  };
}

export async function listTaxDocuments(companyId: string, q: { direction?: 'SALE' | 'PURCHASE'; from?: string; to?: string; gstin?: string; page: number; pageSize: number }) {
  const where = and(
    eq(taxDocuments.companyId, companyId),
    q.direction ? eq(taxDocuments.direction, q.direction) : undefined,
    q.gstin ? eq(taxDocuments.ourGstin, q.gstin) : undefined,
    q.from && isDate(q.from) ? gte(taxDocuments.date, q.from) : undefined,
    q.to && isDate(q.to) ? lte(taxDocuments.date, q.to) : undefined,
  );
  const [rows, [{ n }]] = await Promise.all([
    db.select().from(taxDocuments).where(where).orderBy(desc(taxDocuments.date), desc(taxDocuments.number)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(taxDocuments).where(where),
  ]);
  return { items: rows.map((d) => ({ ...d, ...amounts(d), total: m(d.total) })), total: n };
}

/**
 * Cancel a document and its voucher. An invoice already reported in a filed GSTR-1 should be corrected with a credit
 * note instead; cancelled documents still show in GSTR-1 table 13 (documents issued) as cancelled.
 */
export async function cancelTaxDocument(companyId: string, id: string, reason: string, actor?: string | null) {
  const d = await db.query.taxDocuments.findFirst({ where: and(eq(taxDocuments.id, id), eq(taxDocuments.companyId, companyId)) });
  if (!d) throw new HttpError(404, 'Document not found', undefined, 'NOT_FOUND');
  if (d.status === 'CANCELLED') throw bad(`${d.number} is already cancelled`, 'ALREADY_CANCELLED');
  await cancelVoucher(companyId, d.voucherId, reason, actor);
  await db.transaction(async (tx) => {
    await tx.update(taxDocuments).set({ status: 'CANCELLED' }).where(eq(taxDocuments.id, id));
    await audit(tx, { companyId, entity: 'tax_document', entityId: id, action: 'CANCEL', actor, before: { status: d.status }, after: { status: 'CANCELLED', reason } });
  });
  return getTaxDocument(companyId, id);
}
