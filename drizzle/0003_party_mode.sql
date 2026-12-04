CREATE TYPE "public"."party_mode" AS ENUM('CONTROL', 'TAG');--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "party_mode" "party_mode" DEFAULT 'CONTROL' NOT NULL;