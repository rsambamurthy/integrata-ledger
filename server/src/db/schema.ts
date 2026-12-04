/**
 * Integrata Ledger's tables. Gold's accounting tables (accounts, business partners, journal entries) are the starting
 * point, with three changes: everything belongs to a company, parties replace business partners (a GSTIN sits on a
 * party's address, so one party can hold several), and every voucher remembers the product record it came from.
 */
import { sql } from 'drizzle-orm';
import {
  boolean, date, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

export const accountType = pgEnum('account_type', ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY']);
export const balanceSide = pgEnum('balance_side', ['DEBIT', 'CREDIT']);
export const partySide = pgEnum('party_side', ['RECEIVABLE', 'PAYABLE', 'BOTH']);
export const partyKind = pgEnum('party_kind', ['CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER']);
/** Gold's seven voucher types; sales and purchase invoices (SI, PI) arrive with the ERP's invoices. */
export const voucherType = pgEnum('voucher_type', ['RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI']);
export const voucherStatus = pgEnum('voucher_status', ['DRAFT', 'POSTED', 'CANCELLED']);
export const companyKind = pgEnum('company_kind', ['ASSOCIATION', 'MSME']);

const ts = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => numeric(name, { precision: 15, scale: 2 });

export const companies = pgTable('companies', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  kind: companyKind('kind').notNull(),
  pan: text('pan'),
  /** State of the registered office (two-digit GST state code, e.g. 33 Tamil Nadu). */
  stateCode: text('state_code'),
  /** Month the financial year starts (4 = April, India). */
  fyStartMonth: smallint('fy_start_month').notNull().default(4),
  currency: text('currency').notNull().default('INR'),
  template: text('template').notNull(),
  integrataOrgId: text('integrata_org_id'),
  /** Number each product's vouchers in its own series (GOLD-RV-2026-27-0001, ERP-RV-…) instead of one shared series. */
  seriesPerProduct: boolean('series_per_product').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const partyTypes = pgTable('party_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  side: partySide('side').notNull(),
  isActive: boolean('is_active').notNull().default(true),
}, (t) => [uniqueIndex('party_types_company_name').on(t.companyId, t.name)]);

export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  code: text('code').notNull(),
  name: text('name').notNull(),
  type: accountType('type').notNull(),
  subType: text('sub_type'),
  parentId: uuid('parent_id'),
  /** Group accounts roll up their children in reports and take no voucher lines. */
  isGroup: boolean('is_group').notNull().default(false),
  /** A control account needs a party of this type on every line (the sub-ledger). */
  partyTypeId: uuid('party_type_id').references(() => partyTypes.id),
  openingBalance: money('opening_balance'),
  openingSide: balanceSide('opening_side'),
  openingDate: date('opening_date'),
  /** Schedule III head for the Companies Act balance sheet (from the ERP). */
  scheduleIii: text('schedule_iii'),
  isSystem: boolean('is_system').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('accounts_company_code').on(t.companyId, t.code)]);

export const parties = pgTable('parties', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: partyKind('kind').notNull(),
  partyTypeId: uuid('party_type_id').references(() => partyTypes.id),
  pan: text('pan'),
  /** The product record this party mirrors (e.g. 'gold:unit' + Gold's unit id). */
  externalSource: text('external_source'),
  externalRef: text('external_ref'),
  bankAccount: text('bank_account'),
  ifsc: text('ifsc'),
  upiVpa: text('upi_vpa'),
  upiPayeeName: text('upi_payee_name'),
  openingBalance: money('opening_balance'),
  openingSide: balanceSide('opening_side'),
  /** Kept (the ERP dropped it on import). */
  openingDate: date('opening_date'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('parties_company_code').on(t.companyId, t.code),
  uniqueIndex('parties_company_external').on(t.companyId, t.externalSource, t.externalRef),
]);

/** A party's addresses; an address with a GSTIN is a GST registration point, so one party can hold several GSTINs. */
export const partyAddresses = pgTable('party_addresses', {
  id: uuid('id').primaryKey().defaultRandom(),
  partyId: uuid('party_id').notNull().references(() => parties.id, { onDelete: 'cascade' }),
  label: text('label').notNull().default('Main'),
  lines: text('lines'),
  city: text('city'),
  pincode: text('pincode'),
  stateCode: text('state_code'),
  gstin: text('gstin'),
  isDefault: boolean('is_default').notNull().default(false),
}, (t) => [index('party_addresses_party').on(t.partyId)]);

export const vouchers = pgTable('vouchers', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  /** RV-2025-26-0001: per company, type and financial year (Gold's numbering). */
  /** Given when the voucher is posted (drafts have none), so cancelled drafts leave no gaps. */
  number: text('number'),
  type: voucherType('type').notNull(),
  financialYear: text('financial_year').notNull(),
  date: date('date').notNull(),
  narration: text('narration').notNull(),
  status: voucherStatus('status').notNull().default('DRAFT'),
  /** Where it came from: product ('gold', 'erp', 'manual'…), record type and id. */
  sourceProduct: text('source_product').notNull().default('manual'),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  /** One event never posts twice. */
  idempotencyKey: text('idempotency_key'),
  createdBy: text('created_by'),
  postedBy: text('posted_by'),
  postedAt: ts('posted_at'),
  cancelledBy: text('cancelled_by'),
  cancelledAt: ts('cancelled_at'),
  cancelReason: text('cancel_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('vouchers_company_number').on(t.companyId, t.number),
  uniqueIndex('vouchers_company_idempotency').on(t.companyId, t.idempotencyKey).where(sql`idempotency_key IS NOT NULL`),
  index('vouchers_company_date').on(t.companyId, t.date),
  index('vouchers_source').on(t.companyId, t.sourceProduct, t.sourceType, t.sourceId),
]);

export const voucherLines = pgTable('voucher_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  voucherId: uuid('voucher_id').notNull().references(() => vouchers.id, { onDelete: 'cascade' }),
  lineNo: smallint('line_no').notNull(),
  accountId: uuid('account_id').notNull().references(() => accounts.id),
  partyId: uuid('party_id').references(() => parties.id),
  debit: money('debit').notNull().default('0'),
  credit: money('credit').notNull().default('0'),
  narration: text('narration'),
}, (t) => [index('voucher_lines_voucher').on(t.voucherId), index('voucher_lines_account').on(t.accountId), index('voucher_lines_party').on(t.partyId)]);

export const numberSeries = pgTable('number_series', {
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  /** '' = the company's shared series; a product's prefix (GOLD) when the company numbers per product. */
  series: text('series').notNull().default(''),
  type: voucherType('type').notNull(),
  financialYear: text('financial_year').notNull(),
  last: integer('last').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.companyId, t.series, t.type, t.financialYear] })]);

/** Year-end close (Gold's financial_year_closes) — a closed year takes no new or changed vouchers. */
export const yearCloses = pgTable('year_closes', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  financialYear: text('financial_year').notNull(),
  status: text('status').notNull().default('CLOSED'),
  netSurplus: money('net_surplus').notNull(),
  closingVoucherId: uuid('closing_voucher_id').references(() => vouchers.id),
  closedBy: text('closed_by'),
  closedAt: ts('closed_at').notNull().defaultNow(),
  reopenedBy: text('reopened_by'),
  reopenedAt: ts('reopened_at'),
}, (t) => [uniqueIndex('year_closes_company_fy').on(t.companyId, t.financialYear)]);

/** Every change, kept (Companies (Accounts) Rules 3(1): an edit log that cannot be switched off). */
export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull(),
  entity: text('entity').notNull(),
  entityId: text('entity_id').notNull(),
  action: text('action').notNull(),
  actor: text('actor'),
  before: jsonb('before'),
  after: jsonb('after'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [index('audit_company_entity').on(t.companyId, t.entity, t.entityId)]);

/** Company API keys (`lg_…`), stored as SHA-256; each carries permissions from the catalogue. */
export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  shown: text('shown').notNull(),
  hash: text('hash').notNull().unique(),
  /** Which product posts with it ('gold', 'erp'…), recorded on its vouchers. */
  product: text('product').notNull().default('api'),
  permissions: text('permissions').array().notNull(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** The API kit's Idempotency-Key answers (sqlStore). */
export const apiIdempotency = pgTable('api_idempotency', {
  scope: text('scope').notNull(),
  key: text('key').notNull(),
  requestHash: text('request_hash').notNull(),
  status: integer('status'),
  body: jsonb('body'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.scope, t.key] })]);
