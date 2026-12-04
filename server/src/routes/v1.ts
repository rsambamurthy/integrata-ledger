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

export interface ApiPrincipal { keyId: string; companyId: string; product: string; permissions: Set<Permission> }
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
  subType: z.string().max(60).nullish(), parentId: Id.nullish(), isGroup: z.boolean().optional(), partyTypeId: Id.nullish(), scheduleIii: z.string().max(60).nullish(), ...Opening,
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
const LedgerQuery = Period.extend({ accountId: Id, partyId: Id.optional() });
const VoucherList = ListQuery.extend({ from: Day.optional(), to: Day.optional(), type: VoucherType.optional(), status: z.enum(['DRAFT', 'POSTED', 'CANCELLED']).optional() });
const PartyList = ListQuery.extend({ search: z.string().max(100).optional(), kind: z.enum(['CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER']).optional() });
const Fy = z.string().regex(/^\d{4}(-\d{2})?$/, { error: 'Financial year like 2026-27' });
export const CloseBody = z.object({ surplusAccountId: Id.optional() });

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
  { method: 'post', path: '/vouchers/cancel-by-source', summary: 'Cancel what one of your records posted', tags: ['Vouchers'], body: CancelBySourceBody, idempotent: true },
  { method: 'get', path: '/reports/trial-balance', summary: 'Trial balance', tags: ['Reports'], query: AsOf },
  { method: 'get', path: '/reports/ledger', summary: 'Ledger of an account (or one party in it)', tags: ['Reports'], query: LedgerQuery },
  { method: 'get', path: '/reports/profit-and-loss', summary: 'Profit and loss / income and expenditure', tags: ['Reports'], query: Period },
  { method: 'get', path: '/reports/balance-sheet', summary: 'Balance sheet', tags: ['Reports'], query: AsOf },
  { method: 'get', path: '/reports/day-book', summary: 'Day book', tags: ['Reports'], query: Period },
  { method: 'get', path: '/years/:fy', summary: 'Year-end preview and status', tags: ['Year end'] },
  { method: 'post', path: '/years/:fy/close', summary: 'Close a financial year', tags: ['Year end'], body: CloseBody, idempotent: true },
  { method: 'post', path: '/years/:fy/reopen', summary: 'Reopen a closed year', tags: ['Year end'], body: CancelBody, idempotent: true },
];

export function v1Router() {
  const r = Router();
  r.get('/openapi.json', (_req, res) => res.json(openApi({ title: 'Integrata Ledger API', version: '1.0.0', keyPrefix: 'lg', routes: ROUTES })));

  r.use(bearerAuth<ApiPrincipal>({
    prefix: 'lg',
    lookup: async (hash) => {
      const k = await db.query.apiKeys.findFirst({ where: and(eq(schema.apiKeys.hash, hash), isNull(schema.apiKeys.revokedAt)) });
      if (!k) return null;
      db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, k.id)).catch(() => {});
      return { keyId: k.id, companyId: k.companyId, product: k.product, permissions: permissions.effective(k.permissions) as Set<Permission> };
    },
    attach: (req, p) => { req.api = p; },
  }));
  r.use(idempotency({ store, scope: (req) => req.api!.companyId }));

  const can = (p: Permission) => permissions.require((req: Request) => req.api?.permissions, p);
  const co = (req: Request) => req.api!.companyId;
  const actor = (req: Request) => `api:${req.api!.product}:${req.api!.keyId.slice(0, 8)}`;

  r.get('/company', ah(async (req, res) => {
    const c = await companies.getCompany(co(req));
    const types = await db.select().from(schema.partyTypes).where(eq(schema.partyTypes.companyId, c.id));
    res.json({ id: c.id, name: c.name, kind: c.kind, currency: c.currency, fyStartMonth: c.fyStartMonth, template: c.template, partyTypes: types });
  }));

  r.get('/accounts', can('reports.view'), ah(async (req, res) => res.json({ items: await companies.listAccounts(co(req)) })));
  r.post('/accounts', can('accounts.manage'), ah(async (req, res) => res.status(201).json(await companies.createAccount(co(req), validate(AccountBody, req.body), actor(req)))));
  r.patch('/accounts/:id', can('accounts.manage'), ah(async (req, res) => res.json(await companies.updateAccount(co(req), validate(Id, req.params.id), validate(AccountBody.partial(), req.body), actor(req)))));

  r.get('/parties', can('reports.view'), ah(async (req, res) => {
    const q = validate(PartyList, req.query);
    const { rows, total } = await companies.listParties(co(req), q);
    res.json(listAnswer(rows, total, q));
  }));
  r.post('/parties', can('parties.manage'), ah(async (req, res) => res.status(201).json(await companies.createParty(co(req), validate(PartyBody, req.body), actor(req)))));
  r.get('/parties/:id', can('reports.view'), ah(async (req, res) => res.json(await companies.getParty(co(req), validate(Id, req.params.id)))));
  r.put('/parties/external/:type/:ref', can('parties.manage'), ah(async (req, res) => {
    const body = validate(PartyBody, req.body);
    const source = `${req.api!.product}:${validate(z.string().max(60), req.params.type)}`;
    res.json(await companies.upsertExternalParty(co(req), { ...body, externalSource: source, externalRef: validate(z.string().max(120), req.params.ref) }, actor(req)));
  }));

  r.get('/vouchers', can('vouchers.view'), ah(async (req, res) => {
    const q = validate(VoucherList, req.query);
    const { rows, total } = await vouchers.listVouchers(co(req), { ...q, since: q.since ? new Date(q.since) : undefined });
    res.json(listAnswer(rows, total, q));
  }));
  r.post('/vouchers', can('vouchers.post'), ah(async (req, res) => {
    const b = validate(VoucherBody, req.body);
    const key = req.get('idempotency-key');
    const v = await vouchers.createVoucher(co(req), {
      ...b, source: { product: req.api!.product, type: b.source?.type, id: b.source?.id },
      idempotencyKey: key ? `${req.api!.product}:${key}` : null,
    }, actor(req));
    res.status(v.replayed ? 200 : 201).json(v);
  }));
  r.get('/vouchers/:id', can('vouchers.view'), ah(async (req, res) => res.json(await vouchers.getVoucher(co(req), validate(Id, req.params.id)))));
  r.patch('/vouchers/:id', can('vouchers.post'), ah(async (req, res) => res.json(await vouchers.updateDraft(co(req), validate(Id, req.params.id), validate(DraftBody, req.body), actor(req)))));
  r.post('/vouchers/cancel-by-source', can('vouchers.cancel'), ah(async (req, res) => {
    const b = validate(CancelBySourceBody, req.body);
    res.json({ items: await vouchers.cancelBySource(co(req), { product: req.api!.product, type: b.type, id: b.id }, b.reason, actor(req)) });
  }));
  r.post('/vouchers/:id/post', can('vouchers.post'), ah(async (req, res) => res.json(await vouchers.postVoucher(co(req), validate(Id, req.params.id), actor(req)))));
  r.post('/vouchers/:id/cancel', can('vouchers.cancel'), ah(async (req, res) => res.json(await vouchers.cancelVoucher(co(req), validate(Id, req.params.id), validate(CancelBody, req.body).reason, actor(req)))));

  r.get('/reports/trial-balance', can('reports.view'), ah(async (req, res) => res.json(await reports.trialBalance(co(req), validate(AsOf, req.query).asOf))));
  r.get('/reports/ledger', can('reports.view'), ah(async (req, res) => res.json(await reports.ledger(co(req), validate(LedgerQuery, req.query)))));
  r.get('/reports/profit-and-loss', can('reports.view'), ah(async (req, res) => {
    const q = validate(Period, req.query);
    const { netSurplus: _n, ...out } = await reports.profitAndLoss(co(req), q.from, q.to);
    res.json(out);
  }));
  r.get('/reports/balance-sheet', can('reports.view'), ah(async (req, res) => res.json(await reports.balanceSheet(co(req), validate(AsOf, req.query).asOf))));
  r.get('/reports/day-book', can('reports.view'), ah(async (req, res) => { const q = validate(Period, req.query); res.json(await reports.dayBook(co(req), q.from, q.to)); }));

  const withoutNet = <T extends { netSurplus: number }>({ netSurplus: _n, ...rest }: T) => rest;
  r.get('/years/:fy', can('reports.view'), ah(async (req, res) => res.json(withoutNet(await yearEnd.previewClose(co(req), validate(Fy, req.params.fy))))));
  r.post('/years/:fy/close', can('periods.close'), ah(async (req, res) => res.json(withoutNet(await yearEnd.closeYear(co(req), validate(Fy, req.params.fy), { ...validate(CloseBody, req.body ?? {}), actor: actor(req) })))));
  r.post('/years/:fy/reopen', can('periods.close'), ah(async (req, res) => res.json(withoutNet(await yearEnd.reopenYear(co(req), validate(Fy, req.params.fy), validate(CancelBody, req.body).reason, actor(req))))));

  return r;
}
