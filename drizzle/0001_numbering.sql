ALTER TABLE "companies" ADD COLUMN "series_per_product" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "number_series" ADD COLUMN "series" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "number_series" DROP CONSTRAINT "number_series_company_id_type_financial_year_pk";--> statement-breakpoint
ALTER TABLE "number_series" ADD CONSTRAINT "number_series_company_id_series_type_financial_year_pk" PRIMARY KEY("company_id","series","type","financial_year");--> statement-breakpoint
ALTER TABLE "vouchers" ALTER COLUMN "number" DROP NOT NULL;
