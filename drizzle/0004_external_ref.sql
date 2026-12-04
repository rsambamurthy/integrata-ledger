ALTER TABLE "vouchers" ADD COLUMN "external_ref" text;--> statement-breakpoint
CREATE INDEX "vouchers_external" ON "vouchers" USING btree ("company_id","source_product","external_ref");--> statement-breakpoint
-- Vouchers a migration brought in mirror the product record named in their key (<product>:migration:<ref>).
UPDATE "vouchers" SET "external_ref" = substr("idempotency_key", length("source_product") + 12)
 WHERE "idempotency_key" LIKE "source_product" || ':migration:%' AND "external_ref" IS NULL;
