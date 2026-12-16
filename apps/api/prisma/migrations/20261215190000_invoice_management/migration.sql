-- Extend the existing invoice tables for drafts, issuance, and hashed public links.
-- Amounts stay in integer minor units. PENDING is renamed to ISSUED.

ALTER TYPE "InvoiceStatus" RENAME VALUE 'PENDING' TO 'ISSUED';

ALTER TABLE "invoices" ADD COLUMN "buyer_company" TEXT;
ALTER TABLE "invoices" ADD COLUMN "buyer_country" CHAR(2) NOT NULL;
ALTER TABLE "invoices" ADD COLUMN "buyer_address" TEXT;
ALTER TABLE "invoices" ADD COLUMN "issue_date" DATE NOT NULL;
ALTER TABLE "invoices" ADD COLUMN "discount_minor" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN "public_token_expires_at" TIMESTAMPTZ(6);

ALTER TABLE "invoices" ALTER COLUMN "buyer_email" SET NOT NULL;
ALTER TABLE "invoices" ALTER COLUMN "due_at" SET NOT NULL;

ALTER TABLE "invoices" RENAME COLUMN "public_token" TO "public_token_hash";
ALTER INDEX "invoices_public_token_key" RENAME TO "invoices_public_token_hash_key";

CREATE INDEX "invoices_business_id_buyer_name_idx" ON "invoices"("business_id", "buyer_name");

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_discount_nonnegative" CHECK ("discount_minor" >= 0);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_total_equation" CHECK ("total_minor" = "subtotal_minor" + "tax_minor" - "discount_minor");

ALTER TABLE "invoice_items" ADD COLUMN "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "invoice_items" ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL;
