-- Merchant onboarding (Step 16).

-- 1. Verification statuses. Existing values are renamed in place, so stored rows keep their
--    meaning: UNVERIFIED -> NOT_STARTED, PENDING_REVIEW -> SUBMITTED, VERIFIED -> APPROVED.
ALTER TYPE "BusinessVerificationStatus" RENAME VALUE 'UNVERIFIED' TO 'NOT_STARTED';
ALTER TYPE "BusinessVerificationStatus" RENAME VALUE 'PENDING_REVIEW' TO 'SUBMITTED';
ALTER TYPE "BusinessVerificationStatus" RENAME VALUE 'VERIFIED' TO 'APPROVED';
ALTER TYPE "BusinessVerificationStatus" ADD VALUE 'IN_PROGRESS' AFTER 'NOT_STARTED';
ALTER TYPE "BusinessVerificationStatus" ADD VALUE 'UNDER_REVIEW' AFTER 'SUBMITTED';
ALTER TYPE "BusinessVerificationStatus" ADD VALUE 'REQUIRES_MORE_INFORMATION';

-- 2. Business profile.
ALTER TABLE "businesses"
  ADD COLUMN "industry" TEXT,
  ADD COLUMN "operating_countries" CHAR(2)[] NOT NULL DEFAULT '{}',
  ADD COLUMN "expected_monthly_volume" TEXT,
  ADD COLUMN "main_activities" TEXT,
  ADD CONSTRAINT "businesses_expected_monthly_volume_check" CHECK (
    "expected_monthly_volume" IS NULL
    OR "expected_monthly_volume" IN ('UNDER_10K', 'FROM_10K_TO_50K', 'FROM_50K_TO_250K', 'FROM_250K_TO_1M', 'OVER_1M')
  );

-- 3. Email verification.
ALTER TABLE "users" ADD COLUMN "email_verified_at" TIMESTAMPTZ(6);

CREATE TABLE "email_verification_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "email_verification_tokens"("token_hash");
CREATE INDEX "email_verification_tokens_user_id_idx" ON "email_verification_tokens"("user_id");

-- 4. Documents belong to the business. A draft document has no submission yet.
ALTER TABLE "verification_documents"
  ADD COLUMN "business_id" UUID,
  ADD COLUMN "category" TEXT NOT NULL DEFAULT 'OTHER',
  ADD COLUMN "scan_status" TEXT NOT NULL DEFAULT 'NOT_SCANNED',
  ADD COLUMN "uploaded_by_user_id" UUID;
UPDATE "verification_documents" d
SET "business_id" = v."business_id"
FROM "business_verifications" v
WHERE v."id" = d."verification_id";
ALTER TABLE "verification_documents"
  ALTER COLUMN "business_id" SET NOT NULL,
  ALTER COLUMN "verification_id" DROP NOT NULL,
  ADD CONSTRAINT "verification_documents_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "verification_documents_uploaded_by_user_id_fkey" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "verification_documents_category_check" CHECK (
    "category" IN ('REGISTRATION_CERTIFICATE', 'TRADING_LICENCE', 'PROOF_OF_ADDRESS', 'OWNER_IDENTITY', 'OTHER')
  ),
  ADD CONSTRAINT "verification_documents_scan_status_check" CHECK (
    "scan_status" IN ('NOT_SCANNED', 'CLEAN', 'INFECTED', 'FAILED')
  );
CREATE INDEX "verification_documents_business_id_idx" ON "verification_documents"("business_id");

-- 5. Review details and history.
ALTER TABLE "business_verifications"
  ADD COLUMN "requested_information" TEXT,
  ADD COLUMN "review_started_at" TIMESTAMPTZ(6);

CREATE TABLE "business_verification_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" UUID NOT NULL,
  "verification_id" UUID,
  "from_status" "BusinessVerificationStatus",
  "to_status" "BusinessVerificationStatus" NOT NULL,
  "actor_user_id" UUID,
  "actor_type" TEXT NOT NULL,
  "note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "business_verification_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_verification_events_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "business_verification_events_verification_id_fkey" FOREIGN KEY ("verification_id") REFERENCES "business_verifications"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "business_verification_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "business_verification_events_actor_type_check" CHECK ("actor_type" IN ('MERCHANT', 'REVIEWER', 'PROVIDER', 'SYSTEM'))
);
CREATE INDEX "business_verification_events_business_id_created_at_idx" ON "business_verification_events"("business_id", "created_at");

-- 6. Owners, directors and beneficial owners. Ownership is in basis points (10000 = 100%).
CREATE TABLE "business_owners" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" UUID NOT NULL,
  "full_name" TEXT NOT NULL,
  "roles" TEXT[] NOT NULL,
  "ownership_basis_points" INTEGER,
  "country_of_residence" CHAR(2),
  "is_beneficial_owner" BOOLEAN NOT NULL DEFAULT false,
  "created_by_user_id" UUID,
  "removed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "business_owners_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_owners_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "business_owners_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "business_owners_ownership_check" CHECK ("ownership_basis_points" IS NULL OR "ownership_basis_points" BETWEEN 1 AND 10000),
  CONSTRAINT "business_owners_roles_check" CHECK (
    cardinality("roles") > 0 AND "roles" <@ ARRAY['DIRECTOR', 'SHAREHOLDER', 'SIGNATORY', 'OTHER']::TEXT[]
  )
);
CREATE INDEX "business_owners_business_id_idx" ON "business_owners"("business_id");

CREATE TABLE "business_owner_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "owner_id" UUID NOT NULL,
  "business_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "actor_user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "business_owner_history_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_owner_history_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "business_owners"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "business_owner_history_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "business_owner_history_action_check" CHECK ("action" IN ('CREATED', 'UPDATED', 'REMOVED'))
);
CREATE INDEX "business_owner_history_business_id_idx" ON "business_owner_history"("business_id", "created_at");

-- 7. Verification provider sessions and webhook dedupe.
CREATE TABLE "verification_provider_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "business_id" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "external_reference" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "simulated" BOOLEAN NOT NULL,
  "result_summary" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "verification_provider_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "verification_provider_sessions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "verification_provider_sessions_status_check" CHECK ("status" IN ('CREATED', 'PENDING', 'COMPLETED_CLEAR', 'COMPLETED_REVIEW', 'FAILED'))
);
CREATE UNIQUE INDEX "verification_provider_sessions_provider_external_reference_key" ON "verification_provider_sessions"("provider", "external_reference");
CREATE INDEX "verification_provider_sessions_business_id_idx" ON "verification_provider_sessions"("business_id");

CREATE TABLE "webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL,
  "event_id" TEXT NOT NULL,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processed_at" TIMESTAMPTZ(6),
  CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider", "event_id");
