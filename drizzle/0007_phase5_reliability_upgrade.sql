-- 0007_phase5_reliability_upgrade.sql
-- Safe additive columns for split payments, payment verification, carton unit conversion, and offline price reconciliation.

ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "payment_status" text NOT NULL DEFAULT 'paid';
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "price_variance" boolean NOT NULL DEFAULT false;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "price_variance_note" text;

ALTER TABLE "sale_items" ADD COLUMN IF NOT EXISTS "unit_count" integer NOT NULL DEFAULT 1;
ALTER TABLE "sale_items" ADD COLUMN IF NOT EXISTS "offline_unit_price" numeric(12, 2);

ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "verified" boolean NOT NULL DEFAULT true;
