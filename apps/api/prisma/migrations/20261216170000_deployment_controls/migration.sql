-- Deployment controls: verification evidence for assets and a runtime payment kill switch.

-- An asset may be used on Mainnet only after a person records how its issuer and package id were
-- checked. Nothing is assumed about any token.
ALTER TABLE "supported_assets"
  ADD COLUMN "verified_at" TIMESTAMPTZ(6),
  ADD COLUMN "verified_by_user_id" UUID,
  ADD COLUMN "verification_reference" TEXT;

ALTER TABLE "supported_assets"
  ADD CONSTRAINT "supported_assets_verified_by_user_id_fkey" FOREIGN KEY ("verified_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "supported_assets_decimals_check" CHECK ("decimals" BETWEEN 0 AND 18),
  ADD CONSTRAINT "supported_assets_network_check" CHECK ("network" IN ('localnet', 'devnet', 'testnet', 'mainnet')),
  ADD CONSTRAINT "supported_assets_verification_check" CHECK (
    ("verified_at" IS NULL AND "verification_reference" IS NULL)
    OR ("verified_at" IS NOT NULL AND length(trim("verification_reference")) > 0)
  );

-- Runtime switches an operator can flip without a deploy. A missing row means "not engaged".
CREATE TABLE "platform_flags" (
  "key" TEXT NOT NULL,
  "engaged" BOOLEAN NOT NULL,
  "reason" TEXT,
  "updated_by_user_id" UUID,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_flags_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "platform_flags_key_check" CHECK ("key" IN ('payments_kill_switch')),
  CONSTRAINT "platform_flags_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
