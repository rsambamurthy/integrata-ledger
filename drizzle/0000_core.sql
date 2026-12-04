CREATE TYPE "public"."account_type" AS ENUM('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY');--> statement-breakpoint
CREATE TYPE "public"."balance_side" AS ENUM('DEBIT', 'CREDIT');--> statement-breakpoint
CREATE TYPE "public"."company_kind" AS ENUM('ASSOCIATION', 'MSME');--> statement-breakpoint
CREATE TYPE "public"."party_kind" AS ENUM('CUSTOMER', 'SUPPLIER', 'BANK', 'UNIT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."party_side" AS ENUM('RECEIVABLE', 'PAYABLE', 'BOTH');--> statement-breakpoint
CREATE TYPE "public"."voucher_status" AS ENUM('DRAFT', 'POSTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."voucher_type" AS ENUM('RV', 'PV', 'JV', 'BV', 'CV', 'DN', 'CN', 'SI', 'PI');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" "account_type" NOT NULL,
	"sub_type" text,
	"parent_id" uuid,
	"is_group" boolean DEFAULT false NOT NULL,
	"party_type_id" uuid,
	"opening_balance" numeric(15, 2),
	"opening_side" "balance_side",
	"opening_date" date,
	"schedule_iii" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_idempotency" (
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" integer,
	"body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_idempotency_scope_key_pk" PRIMARY KEY("scope","key")
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"shown" text NOT NULL,
	"hash" text NOT NULL,
	"product" text DEFAULT 'api' NOT NULL,
	"permissions" text[] NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" text NOT NULL,
	"actor" text,
	"before" jsonb,
	"after" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"kind" "company_kind" NOT NULL,
	"pan" text,
	"state_code" text,
	"fy_start_month" smallint DEFAULT 4 NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"template" text NOT NULL,
	"integrata_org_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "number_series" (
	"company_id" uuid NOT NULL,
	"type" "voucher_type" NOT NULL,
	"financial_year" text NOT NULL,
	"last" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "number_series_company_id_type_financial_year_pk" PRIMARY KEY("company_id","type","financial_year")
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" "party_kind" NOT NULL,
	"party_type_id" uuid,
	"pan" text,
	"external_source" text,
	"external_ref" text,
	"bank_account" text,
	"ifsc" text,
	"upi_vpa" text,
	"upi_payee_name" text,
	"opening_balance" numeric(15, 2),
	"opening_side" "balance_side",
	"opening_date" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "party_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"party_id" uuid NOT NULL,
	"label" text DEFAULT 'Main' NOT NULL,
	"lines" text,
	"city" text,
	"pincode" text,
	"state_code" text,
	"gstin" text,
	"is_default" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "party_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"side" "party_side" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voucher_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voucher_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"account_id" uuid NOT NULL,
	"party_id" uuid,
	"debit" numeric(15, 2) DEFAULT '0' NOT NULL,
	"credit" numeric(15, 2) DEFAULT '0' NOT NULL,
	"narration" text
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"number" text NOT NULL,
	"type" "voucher_type" NOT NULL,
	"financial_year" text NOT NULL,
	"date" date NOT NULL,
	"narration" text NOT NULL,
	"status" "voucher_status" DEFAULT 'DRAFT' NOT NULL,
	"source_product" text DEFAULT 'manual' NOT NULL,
	"source_type" text,
	"source_id" text,
	"idempotency_key" text,
	"created_by" text,
	"posted_by" text,
	"posted_at" timestamp with time zone,
	"cancelled_by" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "year_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"financial_year" text NOT NULL,
	"status" text DEFAULT 'CLOSED' NOT NULL,
	"net_surplus" numeric(15, 2) NOT NULL,
	"closing_voucher_id" uuid,
	"closed_by" text,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reopened_by" text,
	"reopened_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_party_type_id_party_types_id_fk" FOREIGN KEY ("party_type_id") REFERENCES "public"."party_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "number_series" ADD CONSTRAINT "number_series_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_party_type_id_party_types_id_fk" FOREIGN KEY ("party_type_id") REFERENCES "public"."party_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_addresses" ADD CONSTRAINT "party_addresses_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "party_types" ADD CONSTRAINT "party_types_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_lines" ADD CONSTRAINT "voucher_lines_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "year_closes" ADD CONSTRAINT "year_closes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "year_closes" ADD CONSTRAINT "year_closes_closing_voucher_id_vouchers_id_fk" FOREIGN KEY ("closing_voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_company_code" ON "accounts" USING btree ("company_id","code");--> statement-breakpoint
CREATE INDEX "audit_company_entity" ON "audit_log" USING btree ("company_id","entity","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "parties_company_code" ON "parties" USING btree ("company_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "parties_company_external" ON "parties" USING btree ("company_id","external_source","external_ref");--> statement-breakpoint
CREATE INDEX "party_addresses_party" ON "party_addresses" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "party_types_company_name" ON "party_types" USING btree ("company_id","name");--> statement-breakpoint
CREATE INDEX "voucher_lines_voucher" ON "voucher_lines" USING btree ("voucher_id");--> statement-breakpoint
CREATE INDEX "voucher_lines_account" ON "voucher_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "voucher_lines_party" ON "voucher_lines" USING btree ("party_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_company_number" ON "vouchers" USING btree ("company_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_company_idempotency" ON "vouchers" USING btree ("company_id","idempotency_key") WHERE idempotency_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "vouchers_company_date" ON "vouchers" USING btree ("company_id","date");--> statement-breakpoint
CREATE INDEX "vouchers_source" ON "vouchers" USING btree ("company_id","source_product","source_type","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "year_closes_company_fy" ON "year_closes" USING btree ("company_id","financial_year");