-- Business profile, invitations, verification review, and wallet ownership challenges.
-- Wallet rows still store the public address only.

ALTER TABLE "businesses" ADD COLUMN "description" TEXT,
ADD COLUMN "website" TEXT;

CREATE TABLE "business_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "pending_email" TEXT,
    "role" "BusinessRole" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "declined_at" TIMESTAMPTZ(6),
    "invited_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "business_invitations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "business_verifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "status" "BusinessVerificationStatus" NOT NULL,
    "registration_number" TEXT,
    "business_address" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "website" TEXT,
    "description" TEXT,
    "submitted_by_user_id" UUID NOT NULL,
    "reviewer_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "business_verifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "verification_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "verification_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "wallet_verification_challenges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "wallet_id" UUID NOT NULL,
    "nonce_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_verification_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_invitations_token_hash_key" ON "business_invitations"("token_hash");
CREATE INDEX "business_invitations_email_idx" ON "business_invitations"("email");
CREATE INDEX "business_invitations_business_id_idx" ON "business_invitations"("business_id");
CREATE UNIQUE INDEX "business_invitations_business_id_pending_email_key" ON "business_invitations"("business_id", "pending_email");
CREATE INDEX "business_verifications_business_id_created_at_idx" ON "business_verifications"("business_id", "created_at");
CREATE INDEX "business_verifications_status_idx" ON "business_verifications"("status");
CREATE INDEX "verification_documents_verification_id_idx" ON "verification_documents"("verification_id");
CREATE UNIQUE INDEX "wallet_verification_challenges_nonce_hash_key" ON "wallet_verification_challenges"("nonce_hash");
CREATE INDEX "wallet_verification_challenges_wallet_id_expires_at_idx" ON "wallet_verification_challenges"("wallet_id", "expires_at");

ALTER TABLE "business_invitations" ADD CONSTRAINT "business_invitations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_invitations" ADD CONSTRAINT "business_invitations_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "business_verifications" ADD CONSTRAINT "business_verifications_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "business_verifications" ADD CONSTRAINT "business_verifications_submitted_by_user_id_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "business_verifications" ADD CONSTRAINT "business_verifications_reviewer_user_id_fkey" FOREIGN KEY ("reviewer_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "verification_documents" ADD CONSTRAINT "verification_documents_verification_id_fkey" FOREIGN KEY ("verification_id") REFERENCES "business_verifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "wallet_verification_challenges" ADD CONSTRAINT "wallet_verification_challenges_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "wallets" ADD CONSTRAINT "wallets_network_check" CHECK ("network" IN ('testnet', 'mainnet'));
