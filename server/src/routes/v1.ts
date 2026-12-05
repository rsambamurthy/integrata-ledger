/**
 * The public API, /api/v1 (Integrata Standard 4.2), through the API kit: company API keys `lg_…` (bearerAuth),
 * Idempotency-Key on writes (sqlStore), errors in the standard shape, OpenAPI from these zod schemas. Products post
 * with it (Gold, the ERP, VendorGate); every route checks a permission the key carries.
 */
import { Router, type Request } from 'express';
import { bearerAuth, idempotency, ListQuery, listAnswer, openApi, sqlStore, type ApiRoute } from '@integrata/api-kit';
import { ah, validate, z } from '@integrata/server-kit';
import { and, eq, isNull } from 'drizzle-orm';
import { db, pool, schema } from '../db/index.js';
import { permissions, type Permission } from '../lib/permissions.js';
import * as companies from '../services/companies.js';
import * as vouchers from '../services/vouchers.js';
import * as reports from '../services/reports.js';
import * as yearEnd from '../services/yearEnd.js';
import * as gst from '../services/gst/documents.js';
import { RegistrationBody, TaxDocumentBody } from '../services/gst/documents.js';
import * as returns from '../services/gst/returns.js';
import { associationStatus } from '../services/gst/association.js';
import { Settings, saveSettings, settingsOf } from '../services/settings.js';
import { decideMemberCharge } from '../lib/associationGst.js';
import { taxOn } from '../lib/gst.js';
import { money, toPaise } from '../lib/money.js';
import { audit } from '../lib/audit.js';
import * as migration from '../services/migration.js';
import * as external from '../services/external.js';
import { ExternalRef, ExternalVoucher } from '../services/external.js';
import { createHandover, HandoverBody } from '../services/sessions.js';
import { publicUrl } from '../lib/publicUrl.js';
import { MigrationAccounts, MigrationCompare, MigrationParties, MigrationVouchers, MigrationYears } from '../services/migration.js';

export interface ApiPrincipal { keyId: string; companyId: string; product: string; productTenant: string | null; permissions: Set<Permission> }
declare module 'express-serve-static-core' { interface Request { api?: ApiPrincipal } }

const store = sqlStore((text, params) => pool.query(text, params));
export const sweepIdempotency = () => store.sweep();

// ── Input shapes (also the OpenAPI) ───────────────────────────────────────────────────────────────────────────────
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Use a date like 2026-12-04' });
const Amount = z.union([z.string().regex(/^\d+(\.\d{1,2})?$/), z.number().nonnegative()]);
const Id = z.uuid();
export const LineBody = z.object({ accountId: Id, partyId: Id.nullish(), debit: Amount.optional(), credit: Amount.optional(), narration: z.string().max(255).nullish() });
const VoucherType = z.enum(['RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI']);
export const VoucherBody = z.object({
  type: VoucherType, date: Day, narration: z.string().trim().min(1).max(255), lines: z.array(LineBody).min(2).max(500),
  post: z.boolean().default(true),
  source: z.object({ type: z.string().max(60).nullish(), id: z.string().max(120).nullish() }).optional(),
});
export const DraftBody = z.object({ date: Day, narration: z.string().trim().min(1).max(255), lines: z.array(LineBody).min(2).max(500) });
export const CancelBody = z.object({ reason: z.string().trim().min(3).max(500) });
export const CancelBySourceBody = CancelBody.extend({ type: z.string().max(60), id: z.string().max(120) });
const Opening = { openingBalance: Amount.nullish().transform((v) => (v === undefined || v === null ? v : String(v))), openingSide: z.enum(['DEBIT', 'CREDIT']).nullish(), openingDate: Day.nullish() };
export const AccountBody = z.object({
  code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(120), type: z.enum(['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY']),
  subType: z.string().max(60).nullish(), parentId: Id.nullish(), isGroup: z.boolean().optional(), partyTypeId: Id.nullish(), partyMode: z.enum(['CONTROL', 'TAG']).optional(), scheduleIii: z.string().max(60).nullish(), ...Opening,
});
const Address = z.object({
  label: z.string().max(60).optional(), lines: z.string().max(500).nullish(), city: z.string().max(80).nullish(), pincode: z.string().max(10).nullish(),
  stateCode: z.string().regex(/^\d{2}$/).nullish(), gstin: z.string().toUpperCase().nullish(), isDefault: z.boolean().optional(),
});
export const PartyBody = z.object({
  code: z.string().trim().min(1).max(20).optional(), name: z.string().trim().min(1).max(255), kind: z.enum(['CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER']),
  partyTypeId: Id.nullish(), pan: z.string().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, { error: 'PAN looks like ABCDE1234F' }).nullish(),
  bankAccount: z.string().max(30).nullish(), ifsc: z.string().max(15).nullish(), upiVpa: z.string().max(100).nullish(), upiPayeeName: z.string().max(100).nullish(),
  addresses: z.array(Address).max(20).optional(), ...Opening,
});
const Period = z.object({ from: Day, to: Day });
const AsOf = z.object({ asOf: Day });
const Totals = z.object({ from: Day.optional(), to: Day });
const VoucherLinesQuery = z.object({
  from: Day.optional(), to: Day.optional(),
  /** Account codes, comma-separated: only vouchers touching one of them. */
  accounts: z.string().max(2000).optional().transform((x) => (x ? x.split(',').map((c) => c.trim()).filter(Boolean) : undefined)),
  partyKind: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/).optional(),
});
const LedgerQuery = Period.extend({ accountId: Id, partyId: Id.optional() });
const VoucherList = ListQuery.extend({ from: Day.optional(), to: Day.optional(), type: VoucherType.optional(), status: z.enum(['DRAFT', 'POSTED', 'CANCELLED']).optional() });
const PartyList = ListQuery.extend({ search: z.string().max(100).optional(), kind: z.enum(['CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER']).optional() });
const Fy = z.string().regex(/^\d{4}(-\d{2})?$/, { error: 'Financial year like 2026-27' });
export const CloseBody = z.object({ surplusAccountId: Id.optional() });

export const GstinQuery = z.object({ gstin: z.string().toUpperCase(), from: z.iso.date(), to: z.iso.date() });
export const DocumentList = z.object({ direction: z.enum(['SALE', 'PURCHASE']).optional(), gstin: z.string().toUpperCase().optional(), from: z.iso.date().optional(), to: z.iso.date().optional(), ...ListQuery.shape });
export const MemberChargeCheck = z.object({ amount: z.union([z.string(), z.number()]).transform(String), months: z.number().int().min(1).max(12).default(1), date: z.iso.date() });

export const ROUTES: ApiRoute[] = [
  { method: 'get', path: '/company', summary: 'This key\'s company', tags: ['Company'] },
  { method: 'get', path: '/accounts', summary: 'Chart of accounts', tags: ['Accounts'] },
  { method: 'post', path: '/accounts', summary: 'Add an account', tags: ['Accounts'], body: AccountBody, idempotent: true },
  { method: 'patch', path: '/accounts/:id', summary: 'Change an account', tags: ['Accounts'], body: AccountBody.partial(), idempotent: true },
  { method: 'get', path: '/parties', summary: 'Parties (customers, suppliers, banks, units)', tags: ['Parties'], query: PartyList },
  { method: 'post', path: '/parties', summary: 'Add a party', tags: ['Parties'], body: PartyBody, idempotent: true },
  { method: 'get', path: '/parties/:id', summary: 'A party with its addresses', tags: ['Parties'] },
  { method: 'put', path: '/parties/external/:type/:ref', summary: 'Create or update the party that mirrors one of your records', tags: ['Parties'], body: PartyBody, idempotent: true },
  { method: 'get', path: '/vouchers', summary: 'Vouchers, newest first (?since= for polling)', tags: ['Vouchers'], query: VoucherList },
  { method: 'post', path: '/vouchers', summary: 'Enter a voucher (posted unless post is false)', tags: ['Vouchers'], body: VoucherBody, idempotent: true, statuses: { 201: 'Created' } },
  { method: 'get', path: '/vouchers/:id', summary: 'A voucher with its lines', tags: ['Vouchers'] },
  { method: 'patch', path: '/vouchers/:id', summary: 'Change a draft', tags: ['Vouchers'], body: DraftBody, idempotent: true },
  { method: 'post', path: '/vouchers/:id/post', summary: 'Post a draft', tags: ['Vouchers'], idempotent: true },
  { method: 'post', path: '/vouchers/:id/cancel', summary: 'Cancel a voucher (kept, no longer counted)', tags: ['Vouchers'], body: CancelBody, idempotent: true },
  { method: 'put', path: '/vouchers/external/:ref', summary: 'Keep the voucher for one of your records in step with it (created, posted, cancelled, or replaced when a posted entry changed)', tags: ['Vouchers'], body: ExternalVoucher },
  { method: 'post', path: '/vouchers/external/:ref/cancel', summary: 'You deleted the record: cancel its voucher', tags: ['Vouchers'], body: CancelBody },
  { method: 'post', path: '/vouchers/cancel-by-source', summary: 'Cancel what one of your records posted', tags: ['Vouchers'], body: CancelBySourceBody, idempotent: true },
  { method: 'post', path: '/handover', summary: 'A one-time link (2 minutes) that opens Ledger\'s screens, read-only, for one of your signed-in people', tags: ['Screens'], body: HandoverBody, statuses: { 201: 'Created' } },
  { method: 'get', path: '/reports/trial-balance', summary: 'Trial balance', tags: ['Reports'], query: AsOf },
  { method: 'get', path: '/reports/account-totals', summary: 'Total debits and credits posted to each account in a period, by code', tags: ['Reports'], query: Totals },
  { method: 'get', path: '/reports/vouchers', summary: 'Posted vouchers with all their lines, in a period, optionally only those touching some accounts (by code)', tags: ['Reports'], query: VoucherLinesQuery },
  { method: 'get', path: '/reports/ledger', summary: 'Ledger of an account (or one party in it)', tags: ['Reports'], query: LedgerQuery },
  { method: 'get', path: '/reports/profit-and-loss', summary: 'Profit and loss / income and expenditure', tags: ['Reports'], query: Period },
  { method: 'get', path: '/reports/balance-sheet', summary: 'Balance sheet', tags: ['Reports'], query: AsOf },
  { method: 'get', path: '/reports/day-book', summary: 'Day book', tags: ['Reports'], query: Period },
  { method: 'get', path: '/gst/registrations', summary: "The company's GSTINs", tags: ['GST'] },
  { method: 'post', path: '/gst/registrations', summary: 'Add a GSTIN', tags: ['GST'], body: RegistrationBody, idempotent: true, statuses: { 201: 'Created' } },
  { method: 'get', path: '/gst/settings', summary: 'GST and association limits in force, with their dates', tags: ['GST'] },
  { method: 'patch', path: '/gst/settings', summary: 'Change dated GST limits (a new limit is added with its from date)', tags: ['GST'], body: Settings, idempotent: true },
  { method: 'post', path: '/tax-documents', summary: 'Raise a GST invoice / note, or enter a supplier\'s (posts its voucher)', tags: ['GST'], body: TaxDocumentBody, idempotent: true, statuses: { 201: 'Created' } },
  { method: 'get', path: '/tax-documents', summary: 'GST documents', tags: ['GST'], query: DocumentList },
  { method: 'get', path: '/tax-documents/:id', summary: 'A GST document with its lines', tags: ['GST'] },
  { method: 'post', path: '/tax-documents/:id/cancel', summary: 'Cancel a GST document and its voucher', tags: ['GST'], body: CancelBody, idempotent: true },
  { method: 'get', path: '/gst/returns/gstr-1', summary: 'GSTR-1 for a GSTIN and period', tags: ['GST'], query: GstinQuery },
  { method: 'get', path: '/gst/returns/gstr-3b', summary: 'GSTR-3B for a GSTIN and period', tags: ['GST'], query: GstinQuery },
  { method: 'get', path: '/gst/association/:fy', summary: "An association's GST position for a year (Circular 109/28/2019)", tags: ['GST'] },
  { method: 'post', path: '/gst/association/check', summary: 'Exempt or 18% for one apartment\'s maintenance', tags: ['GST'], body: MemberChargeCheck },
  { method: 'put', path: '/migration/accounts', summary: 'Migration: the chart of accounts, matched by code', tags: ['Migration'], body: MigrationAccounts, idempotent: true },
  { method: 'put', path: '/migration/parties', summary: 'Migration: parties, matched by your reference', tags: ['Migration'], body: MigrationParties, idempotent: true },
  { method: 'post', path: '/migration/vouchers', summary: 'Migration: up to 500 vouchers with their own numbers, dates and status; repeats are skipped', tags: ['Migration'], body: MigrationVouchers, idempotent: true },
  { method: 'put', path: '/migration/years', summary: 'Migration: closed and reopened years', tags: ['Migration'], body: MigrationYears, idempotent: true },
  { method: 'post', path: '/migration/finish', summary: 'Migration: carry number series on from the highest imported number', tags: ['Migration'], idempotent: true },
  { method: 'get', path: '/migration/status', summary: 'Migration: what has been brought in', tags: ['Migration'] },
  { method: 'post', path: '/migration/compare', summary: "Migration: your trial balance (and party balances) against Ledger's, to the paisa", tags: ['Migration'], body: MigrationCompare },
  { method: 'get', path: '/years/:fy', summary: 'Year-end preview and status', tags: ['Year end'] },
  { method: 'post', path: '/years/:fy/close', summary: 'Close a financial year', tags: ['Year end'], body: CloseBody, idempotent: true },
  { method: 'post', path: '/years/:fy/reopen', summary: 'Reopen a closed year', tags: ['Year end'], body: CancelBody, idempotent: true },
];

const can = (p: Permission) => permissions.require((req: Request) => req.api?.permissions, p);
const co = (req: Request) => req.api!.companyId;

/**
 * Reading the books: the company, accounts, business partners, vouchers and reports. Mounted by the public API (product
 * keys) and by Ledger's own screens (`routes/app.ts`, sessions), so both read them the same way.
 */
export function readRouter() {
  const r = Router();
  r.get('/company', ah(async (req, res) => {
    const c = await companies.getCompany(co(req));
    const types = await db.select().from(schema.partyTypes).where(eq(schema.partyTypes.companyId, c.id));
    res.json({ id: c.id, name: c.name, kind: c.kind, currency: c.currency, fyStartMonth: c.fyStartMonth, template: c.template, partyTypes: types });
  }));
  r.get('/accounts', can('reports.view'), ah(async (req, res) => res.json({ items: await companies.listAccounts(co(req)) })));
  r.get('/parties', can('reports.view'), ah(async (req, res) => {
    const q = validate(PartyList, req.query);
    const { rows, total } = await companies.listParties(co(req), q);
    res.json(listAnswer(rows, total, q));
  }));
  r.get('/parties/:id', can('reports.view'), ah(async (req, res) => res.json(await companies.getParty(co(req), validate(Id, req.params.id)))));
  r.get('/vouchers', can('vouchers.view'), ah(async (req, res) => {
    const q = validate(VoucherList, req.query);
    const { rows, total } = await vouchers.listVouchers(co(req), { ...q, since: q.since ? new Date(q.since) : undefined });
    res.json(listAnswer(rows, total, q));
  }));
  r.get('/vouchers/:id', can('vouchers.view'), ah(async (req, res) => res.json(await vouchers.getVoucher(co(req), validate(Id, req.params.id)))));
  r.get('/reports/trial-balance', can('reports.view'), ah(async (req, res) => res.json(await reports.trialBalance(co(req), validate(AsOf, req.query).asOf))));
  r.get('/reports/account-totals', can('reports.view'), ah(async (req, res) => { const q = validate(Totals, req.query); res.json(await reports.accountTotals(co(req), q.from ?? null, q.to)); }));
  r.get('/reports/vouchers', can('reports.view'), ah(async (req, res) => res.json(await reports.vouchersWithLines(co(req), req.api!.product, validate(VoucherLinesQuery, req.query)))));
  r.get('/reports/ledger', can('reports.view'), ah(async (req, res) => res.json(await reports.ledger(co(req), validate(LedgerQuery, req.query)))));
  r.get('/reports/profit-and-loss', can('reports.view'), ah(async (req, res) => {
    const q = validate(Period, req.query);
    const { netSurplus: _n, ...out } = await reports.profitAndLoss(co(req), q.from, q.to);
    res.json(out);
  }));
  r.get('/reports/balance-sheet', can('reports.view'), ah(async (req, res) => res.json(await reports.balanceSheet(co(req), validate(AsOf, req.query).asOf))));
  r.get('/reports/day-book', can('reports.view'), ah(async (req, res) => { const q = validate(Period, req.query); res.json(await reports.dayBook(co(req), q.from, q.to)); }));
  return r;
}

export function v1Router() {
  const r = Router();
  r.get('/openapi.json', (_req, res) => res.json(openApi({ title: 'Integrata Ledger API', version: '1.0.0', keyPrefix: 'lg', routes: ROUTES })));

  r.use(bearerAuth<ApiPrincipal>({
    prefix: 'lg',
    lookup: async (hash) => {
      const k = await db.query.apiKeys.findFirst({ where: and(eq(schema.apiKeys.hash, hash), isNull(schema.apiKeys.revokedAt)) });
      if (!k) return null;
      db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, k.id)).catch(() => {});
      return { keyId: k.id, companyId: k.companyId, product: k.product, productTenant: k.productTenant ?? null, permissions: permissions.effective(k.permissions) as Set<Permission> };
    },
    attach: (req, p) => { req.api = p; },
  }));
  r.use(idempotency({ store, scope: (req) => req.api!.companyId }));

  r.use(readRouter());
  // "Open in Integrata Ledger": a product hands one of its signed-in people over to Ledger's screens (read-only).
  r.post('/handover', can('reports.view'), ah(async (req, res) =>
    res.status(201).json(await createHandover(co(req), req.api!.product, validate(HandoverBody, req.body), publicUrl(req)))));
  const actor = (req: Request) => `api:${req.api!.product}:${req.api!.keyId.slice(0, 8)}`;


  r.post('/accounts', can('accounts.manage'), ah(async (req, res) => res.status(201).json(await companies.createAccount(co(req), validate(AccountBody, req.body), actor(req)))));
  r.patch('/accounts/:id', can('accounts.manage'), ah(async (req, res) => res.json(await companies.updateAccount(co(req), validate(Id, req.params.id), validate(AccountBody.partial(), req.body), actor(req)))));

  r.post('/parties', can('parties.manage'), ah(async (req, res) => res.status(201).json(await companies.createParty(co(req), validate(PartyBody, req.body), actor(req)))));
  r.put('/parties/external/:type/:ref', can('parties.manage'), ah(async (req, res) => {
    const body = validate(PartyBody, req.body);
    const source = `${req.api!.product}:${validate(z.string().max(60), req.params.type)}`;
    res.json(await companies.upsertExternalParty(co(req), { ...body, externalSource: source, externalRef: validate(z.string().max(120), req.params.ref) }, actor(req)));
  }));

  r.post('/vouchers', can('vouchers.post'), ah(async (req, res) => {
    const b = validate(VoucherBody, req.body);
    const key = req.get('idempotency-key');
    const v = await vouchers.createVoucher(co(req), {
      ...b, source: { product: req.api!.product, tenant: req.api!.productTenant, type: b.source?.type, id: b.source?.id },
      idempotencyKey: key ? `${req.api!.product}:${key}` : null,
    }, actor(req));
    res.status(v.replayed ? 200 : 201).json(v);
  }));
  r.patch('/vouchers/:id', can('vouchers.post'), ah(async (req, res) => res.json(await vouchers.updateDraft(co(req), validate(Id, req.params.id), validate(DraftBody, req.body), actor(req)))));
  r.put('/vouchers/external/:ref', can('vouchers.post'), can('vouchers.cancel'), ah(async (req, res) =>
    res.json(await external.syncExternal(co(req), req.api!.product, validate(ExternalRef, req.params.ref), validate(ExternalVoucher, req.body), actor(req), req.api!.productTenant))));
  r.post('/vouchers/external/:ref/cancel', can('vouchers.cancel'), ah(async (req, res) =>
    res.json(await external.cancelExternal(co(req), req.api!.product, validate(ExternalRef, req.params.ref), validate(CancelBody, req.body).reason, actor(req)))));
  r.post('/vouchers/cancel-by-source', can('vouchers.cancel'), ah(async (req, res) => {
    const b = validate(CancelBySourceBody, req.body);
    res.json({ items: await vouchers.cancelBySource(co(req), { product: req.api!.product, type: b.type, id: b.id }, b.reason, actor(req)) });
  }));
  r.post('/vouchers/:id/post', can('vouchers.post'), ah(async (req, res) => res.json(await vouchers.postVoucher(co(req), validate(Id, req.params.id), actor(req)))));
  r.post('/vouchers/:id/cancel', can('vouchers.cancel'), ah(async (req, res) => res.json(await vouchers.cancelVoucher(co(req), validate(Id, req.params.id), validate(CancelBody, req.body).reason, actor(req)))));


  // GST
  r.get('/gst/registrations', can('gst.returns'), ah(async (req, res) => res.json({ items: await gst.listRegistrations(co(req)) })));
  r.post('/gst/registrations', can('gst.manage'), ah(async (req, res) => res.status(201).json(await gst.addRegistration(co(req), validate(RegistrationBody, req.body), actor(req)))));
  r.get('/gst/settings', can('gst.returns'), ah(async (req, res) => res.json(await settingsOf(co(req)))));
  r.patch('/gst/settings', can('gst.manage'), ah(async (req, res) => {
    const { before, after } = await saveSettings(co(req), validate(Settings, req.body));
    await audit(db, { companyId: co(req), entity: 'company', entityId: co(req), action: 'SETTINGS', actor: actor(req), before, after });
    res.json(await settingsOf(co(req)));
  }));
  r.post('/tax-documents', can('gst.documents'), ah(async (req, res) => {
    const key = req.get('idempotency-key');
    const b = validate(TaxDocumentBody, req.body);
    const src = b.source;
    const doc = await gst.createTaxDocument(co(req), b, {
      actor: actor(req), idempotencyKey: key ? `${req.api!.product}:${key}` : null,
      source: { product: req.api!.product, tenant: req.api!.productTenant, type: src?.type ?? null, id: src?.id ?? null },
    });
    res.status(doc.replayed ? 200 : 201).json(doc);
  }));
  r.get('/tax-documents', can('vouchers.view'), ah(async (req, res) => res.json(await gst.listTaxDocuments(co(req), validate(DocumentList, req.query)))));
  r.get('/tax-documents/:id', can('vouchers.view'), ah(async (req, res) => res.json(await gst.getTaxDocument(co(req), validate(Id, req.params.id)))));
  r.post('/tax-documents/:id/cancel', can('gst.documents'), ah(async (req, res) => res.json(await gst.cancelTaxDocument(co(req), validate(Id, req.params.id), validate(CancelBody, req.body).reason, actor(req)))));
  r.get('/gst/returns/gstr-1', can('gst.returns'), ah(async (req, res) => { const q = validate(GstinQuery, req.query); res.json(await returns.gstr1(co(req), q.gstin, q.from, q.to)); }));
  r.get('/gst/returns/gstr-3b', can('gst.returns'), ah(async (req, res) => { const q = validate(GstinQuery, req.query); res.json(await returns.gstr3b(co(req), q.gstin, q.from, q.to)); }));
  r.get('/gst/association/:fy', can('gst.returns'), ah(async (req, res) => res.json(await associationStatus(co(req), validate(Fy, req.params.fy)))));
  r.post('/gst/association/check', can('gst.returns'), ah(async (req, res) => {
    const b = validate(MemberChargeCheck, req.body);
    const d = decideMemberCharge(await settingsOf(co(req)), { maintenancePaise: toPaise(b.amount), months: b.months, date: b.date });
    res.json({ ...d, monthly: money(d.monthlyPaise), limit: money(d.limitPaise), tax: money(d.taxability === 'TAXABLE' ? taxOn(toPaise(b.amount), d.rate) : 0) });
  }));

  // Migration: bringing a product's existing books in, before it switches over.
  const product = (req: Request) => req.api!.product;
  r.put('/migration/accounts', can('migration.run'), ah(async (req, res) => res.json(await migration.importAccounts(co(req), validate(MigrationAccounts, req.body), actor(req)))));
  r.put('/migration/parties', can('migration.run'), ah(async (req, res) => res.json(await migration.importParties(co(req), product(req), validate(MigrationParties, req.body), actor(req)))));
  r.post('/migration/vouchers', can('migration.run'), ah(async (req, res) => res.json(await migration.importVouchers(co(req), product(req), validate(MigrationVouchers, req.body), actor(req)))));
  r.put('/migration/years', can('migration.run'), ah(async (req, res) => res.json(await migration.importYears(co(req), product(req), validate(MigrationYears, req.body), actor(req)))));
  r.post('/migration/finish', can('migration.run'), ah(async (req, res) => res.json(await migration.finishMigration(co(req), product(req), actor(req)))));
  r.get('/migration/status', can('migration.run'), ah(async (req, res) => res.json(await migration.migrationStatus(co(req), product(req)))));
  r.post('/migration/compare', can('migration.run'), ah(async (req, res) => res.json(await migration.compareBooks(co(req), product(req), validate(MigrationCompare, req.body)))));

  const withoutNet = <T extends { netSurplus: number }>({ netSurplus: _n, ...rest }: T) => rest;
  r.get('/years/:fy', can('reports.view'), ah(async (req, res) => res.json(withoutNet(await yearEnd.previewClose(co(req), validate(Fy, req.params.fy))))));
  r.post('/years/:fy/close', can('periods.close'), ah(async (req, res) => res.json(withoutNet(await yearEnd.closeYear(co(req), validate(Fy, req.params.fy), { ...validate(CloseBody, req.body ?? {}), actor: actor(req) })))));
  r.post('/years/:fy/reopen', can('periods.close'), ah(async (req, res) => res.json(withoutNet(await yearEnd.reopenYear(co(req), validate(Fy, req.params.fy), validate(CancelBody, req.body).reason, actor(req))))));

  return r;
}
