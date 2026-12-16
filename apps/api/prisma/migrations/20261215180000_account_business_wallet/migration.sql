-- Account, business, and public-wallet fields.
-- Wallet rows keep the public address only. This migration does not add a key or seed column.

CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DEACTIVATED');

ALTER TABLE "users" ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE';

CREATE INDEX "users_status_idx" ON "users"("status");

ALTER TABLE "businesses" ADD COLUMN "owner_id" UUID;
ALTER TABLE "businesses" ADD COLUMN "business_name" TEXT;
ALTER TABLE "businesses" ADD COLUMN "business_type" TEXT;

UPDATE "businesses" AS b
SET "owner_id" = m."user_id"
FROM "business_members" AS m
WHERE m."business_id" = b."id"
  AND m."role" = 'OWNER'
  AND b."owner_id" IS NULL;

UPDATE "businesses"
SET
  "business_name" = COALESCE("business_name", "legal_name"),
  "business_type" = COALESCE("business_type", 'Unspecified')
WHERE "business_name" IS NULL OR "business_type" IS NULL;

ALTER TABLE "businesses" ALTER COLUMN "owner_id" SET NOT NULL;
ALTER TABLE "businesses" ALTER COLUMN "business_name" SET NOT NULL;
ALTER TABLE "businesses" ALTER COLUMN "business_type" SET NOT NULL;

CREATE UNIQUE INDEX "businesses_registration_number_key" ON "businesses"("registration_number");
CREATE INDEX "businesses_owner_id_idx" ON "businesses"("owner_id");

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_owner_id_fkey"
  FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "business_members_business_id_role_idx" ON "business_members"("business_id", "role");

DROP INDEX "wallets_address_idx";
DROP INDEX "wallets_business_id_address_network_key";

ALTER TABLE "wallets" RENAME COLUMN "address" TO "wallet_address";
ALTER TABLE "wallets" ADD COLUMN "is_verified" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "wallets" ADD COLUMN "updated_at" TIMESTAMPTZ(6);

UPDATE "wallets" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;

ALTER TABLE "wallets" ALTER COLUMN "updated_at" SET NOT NULL;

CREATE INDEX "wallets_business_id_idx" ON "wallets"("business_id");
CREATE UNIQUE INDEX "wallets_wallet_address_network_key" ON "wallets"("wallet_address", "network");
