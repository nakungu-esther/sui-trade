-- The previous check let verified_at be set with a NULL reference: length(trim(NULL)) is NULL,
-- and a CHECK that evaluates to NULL passes. Compare against a non-null value instead.
ALTER TABLE "supported_assets" DROP CONSTRAINT "supported_assets_verification_check";
ALTER TABLE "supported_assets"
  ADD CONSTRAINT "supported_assets_verification_check" CHECK (
    ("verified_at" IS NULL AND "verification_reference" IS NULL)
    OR ("verified_at" IS NOT NULL AND coalesce(length(trim("verification_reference")), 0) > 0)
  );
