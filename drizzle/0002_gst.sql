CREATE TYPE "public"."gst_direction" AS ENUM('SALE', 'PURCHASE');--> statement-breakpoint
CREATE TYPE "public"."gst_doc_kind" AS ENUM('INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE');--> statement-breakpoint
CREATE TYPE "public"."gst_doc_status" AS ENUM('POSTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."gst_supply_type" AS ENUM('REGULAR', 'EXPORT_WPAY', 'EXPORT_WOPAY', 'SEZ_WPAY', 'SEZ_WOPAY');--> statement-breakpoint
CREATE TYPE "public"."gst_taxability" AS ENUM('TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST', 'NOT_SUPPLY');--> statement-breakpoint
CREATE TABLE "gst_registrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"gstin" text NOT NULL,
	"state_code" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"registered_from" date NOT NULL,
	"cancelled_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_document_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"hsn_sac" text,
	"uom" text,
	"quantity" numeric(18, 3),
	"taxability" "gst_taxability" NOT NULL,
	"rate" numeric(5, 2) NOT NULL,
	"cess_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
	"taxable_value" numeric(15, 2) NOT NULL,
	"cgst" numeric(15, 2) NOT NULL,
	"sgst" numeric(15, 2) NOT NULL,
	"igst" numeric(15, 2) NOT NULL,
	"cess" numeric(15, 2) NOT NULL,
	"account_id" uuid NOT NULL,
	"itc_eligible" boolean DEFAULT true NOT NULL,
	"rule" text
);
--> statement-breakpoint
CREATE TABLE "tax_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"registration_id" uuid NOT NULL,
	"direction" "gst_direction" NOT NULL,
	"kind" "gst_doc_kind" NOT NULL,
	"number" text NOT NULL,
	"date" date NOT NULL,
	"financial_year" text NOT NULL,
	"our_gstin" text NOT NULL,
	"our_state_code" text NOT NULL,
	"party_id" uuid NOT NULL,
	"party_name" text NOT NULL,
	"party_gstin" text,
	"party_state_code" text,
	"place_of_supply" text NOT NULL,
	"supply_type" "gst_supply_type" DEFAULT 'REGULAR' NOT NULL,
	"reverse_charge" boolean DEFAULT false NOT NULL,
	"original_number" text,
	"original_date" date,
	"export_details" jsonb,
	"taxable_value" numeric(15, 2) NOT NULL,
	"cgst" numeric(15, 2) NOT NULL,
	"sgst" numeric(15, 2) NOT NULL,
	"igst" numeric(15, 2) NOT NULL,
	"cess" numeric(15, 2) NOT NULL,
	"total" numeric(15, 2) NOT NULL,
	"status" "gst_doc_status" DEFAULT 'POSTED' NOT NULL,
	"voucher_id" uuid NOT NULL,
	"source_product" text DEFAULT 'manual' NOT NULL,
	"source_tenant" text,
	"source_type" text,
	"source_id" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "product_tenant" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "settings" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "source_tenant" text;--> statement-breakpoint
ALTER TABLE "gst_registrations" ADD CONSTRAINT "gst_registrations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_document_lines" ADD CONSTRAINT "tax_document_lines_document_id_tax_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."tax_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_document_lines" ADD CONSTRAINT "tax_document_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_documents" ADD CONSTRAINT "tax_documents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_documents" ADD CONSTRAINT "tax_documents_registration_id_gst_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."gst_registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_documents" ADD CONSTRAINT "tax_documents_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_documents" ADD CONSTRAINT "tax_documents_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gst_registrations_gstin" ON "gst_registrations" USING btree ("company_id","gstin");--> statement-breakpoint
CREATE UNIQUE INDEX "gst_registrations_code" ON "gst_registrations" USING btree ("company_id","code");--> statement-breakpoint
CREATE INDEX "tax_document_lines_document" ON "tax_document_lines" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_documents_outward_number" ON "tax_documents" USING btree ("company_id","our_gstin","financial_year","number") WHERE "tax_documents"."direction" = 'SALE';--> statement-breakpoint
CREATE UNIQUE INDEX "tax_documents_inward_number" ON "tax_documents" USING btree ("company_id","party_id","financial_year","kind","number") WHERE "tax_documents"."direction" = 'PURCHASE';--> statement-breakpoint
CREATE UNIQUE INDEX "tax_documents_idempotency" ON "tax_documents" USING btree ("company_id","idempotency_key") WHERE "tax_documents"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "tax_documents_period" ON "tax_documents" USING btree ("company_id","our_gstin","date");