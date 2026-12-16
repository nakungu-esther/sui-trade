-- Step 21: merchant disputes, refunds and payment reversals.
--
-- A refund is a new outgoing transaction from the merchant's own wallet. It never reverses the
-- original on-chain payment, and it never reverses a fiat payout. Rows here record requests,
-- approvals and independently verified results; nothing in the database moves money.

-- ---------------------------------------------------------------- disputes

CREATE TABLE "disputes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "invoice_id" UUID,
    "dispute_reference" TEXT NOT NULL,
    "dispute_type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "opened_by_user_id" UUID,
    "assigned_reviewer_id" UUID,
    "resolution" TEXT,
    "resolution_notes" TEXT,
    "resolved_by_user_id" UUID,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "disputes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "disputes_type_check" CHECK ("dispute_type" IN (
        'PAYMENT_NOT_RECEIVED','DUPLICATE_PAYMENT','INCORRECT_AMOUNT','WRONG_RECIPIENT',
        'SERVICE_NOT_DELIVERED','UNAUTHORIZED_PAYMENT','OTHER')),
    CONSTRAINT "disputes_status_check" CHECK ("status" IN (
        'OPEN','UNDER_REVIEW','AWAITING_INFORMATION','ESCALATED','RESOLVED','REJECTED','CLOSED')),
    CONSTRAINT "disputes_priority_check" CHECK ("priority" IN ('LOW','NORMAL','HIGH','URGENT')),
    CONSTRAINT "disputes_resolution_check" CHECK ("resolution" IS NULL OR "resolution" IN (
        'REFUND_AUTHORIZED','NO_REFUND','INFORMATION_CORRECTED','REFERRED_EXTERNALLY','OTHER')),
    CONSTRAINT "disputes_description_check" CHECK (length("description") BETWEEN 10 AND 4000),
    -- An undecided dispute is active; a decided one carries its decision, reasons and time.
    CONSTRAINT "disputes_decided_check" CHECK (
        ("resolution" IS NULL AND "resolved_at" IS NULL
            AND "status" IN ('OPEN','UNDER_REVIEW','AWAITING_INFORMATION','ESCALATED'))
        OR ("resolution" IS NOT NULL AND "resolved_at" IS NOT NULL AND "resolution_notes" IS NOT NULL
            AND "status" IN ('RESOLVED','REJECTED','CLOSED'))),
    CONSTRAINT "disputes_closed_check" CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "disputes_dispute_reference_key" ON "disputes" ("dispute_reference");
-- One active dispute per payment and issue type.
CREATE UNIQUE INDEX "disputes_active_payment_type_key" ON "disputes" ("payment_id", "dispute_type")
    WHERE "status" IN ('OPEN','UNDER_REVIEW','AWAITING_INFORMATION','ESCALATED');
CREATE INDEX "disputes_business_idx" ON "disputes" ("business_id", "opened_at" DESC);
CREATE INDEX "disputes_status_idx" ON "disputes" ("status", "opened_at" DESC);
CREATE INDEX "disputes_reviewer_idx" ON "disputes" ("assigned_reviewer_id", "status");
CREATE INDEX "disputes_payment_idx" ON "disputes" ("payment_id");
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_opened_by_user_id_fkey"
    FOREIGN KEY ("opened_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_assigned_reviewer_id_fkey"
    FOREIGN KEY ("assigned_reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_resolved_by_user_id_fkey"
    FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "disputes_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'disputes are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."payment_id", NEW."invoice_id", NEW."dispute_reference", NEW."dispute_type",
        NEW."description", NEW."opened_at", NEW."created_at")
       IS DISTINCT FROM (OLD."business_id", OLD."payment_id", OLD."invoice_id", OLD."dispute_reference", OLD."dispute_type",
        OLD."description", OLD."opened_at", OLD."created_at")
       OR (NEW."opened_by_user_id" IS NOT NULL AND NEW."opened_by_user_id" IS DISTINCT FROM OLD."opened_by_user_id") THEN
        RAISE EXCEPTION 'the dispute subject cannot be changed';
    END IF;
    IF OLD."status" = 'CLOSED' AND (
        (NEW."status", NEW."priority", NEW."resolution", NEW."resolution_notes", NEW."closed_at")
            IS DISTINCT FROM (OLD."status", OLD."priority", OLD."resolution", OLD."resolution_notes", OLD."closed_at")
        OR (NEW."assigned_reviewer_id" IS NOT NULL AND NEW."assigned_reviewer_id" IS DISTINCT FROM OLD."assigned_reviewer_id")) THEN
        RAISE EXCEPTION 'a closed dispute cannot be changed';
    END IF;
    IF OLD."resolution" IS NOT NULL AND (NEW."resolution", NEW."resolution_notes", NEW."resolved_at")
       IS DISTINCT FROM (OLD."resolution", OLD."resolution_notes", OLD."resolved_at") THEN
        RAISE EXCEPTION 'a dispute decision cannot be changed; open a new dispute';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "disputes_guard" BEFORE UPDATE OR DELETE ON "disputes"
    FOR EACH ROW EXECUTE FUNCTION "disputes_guard"();

-- Evidence files live in private document storage; file_reference is an opaque storage key that is
-- never returned to clients or mapped to a public URL.
CREATE TABLE "dispute_evidence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "dispute_id" UUID NOT NULL,
    "uploaded_by_user_id" UUID,
    "uploaded_by_reviewer" BOOLEAN NOT NULL DEFAULT false,
    "file_reference" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "scan_status" TEXT NOT NULL,
    "uploaded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dispute_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dispute_evidence_reference_check" CHECK ("file_reference" ~ '^private:dispute:[0-9a-f-]{36}$'),
    CONSTRAINT "dispute_evidence_type_check" CHECK ("file_type" IN ('application/pdf','image/jpeg','image/png')),
    CONSTRAINT "dispute_evidence_size_check" CHECK ("size_bytes" > 0),
    CONSTRAINT "dispute_evidence_scan_check" CHECK ("scan_status" IN ('CLEAN','NOT_SCANNED'))
);
CREATE UNIQUE INDEX "dispute_evidence_file_reference_key" ON "dispute_evidence" ("file_reference");
CREATE INDEX "dispute_evidence_dispute_idx" ON "dispute_evidence" ("dispute_id", "uploaded_at");
ALTER TABLE "dispute_evidence" ADD CONSTRAINT "dispute_evidence_dispute_id_fkey"
    FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispute_evidence" ADD CONSTRAINT "dispute_evidence_uploaded_by_user_id_fkey"
    FOREIGN KEY ("uploaded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "dispute_evidence_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'dispute evidence is retained and cannot be deleted';
    END IF;
    IF (NEW."dispute_id", NEW."file_reference", NEW."file_name", NEW."file_type", NEW."size_bytes", NEW."sha256",
        NEW."scan_status", NEW."uploaded_at", NEW."uploaded_by_reviewer")
       IS DISTINCT FROM (OLD."dispute_id", OLD."file_reference", OLD."file_name", OLD."file_type", OLD."size_bytes", OLD."sha256",
        OLD."scan_status", OLD."uploaded_at", OLD."uploaded_by_reviewer")
       OR (NEW."uploaded_by_user_id" IS NOT NULL AND NEW."uploaded_by_user_id" IS DISTINCT FROM OLD."uploaded_by_user_id") THEN
        RAISE EXCEPTION 'dispute evidence cannot be changed';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "dispute_evidence_guard" BEFORE UPDATE OR DELETE ON "dispute_evidence"
    FOR EACH ROW EXECUTE FUNCTION "dispute_evidence_guard"();

-- Every action on a dispute, in order. INTERNAL entries are never shown to merchants.
CREATE TABLE "dispute_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "dispute_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "kind" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dispute_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dispute_events_kind_check" CHECK ("kind" IN (
        'OPENED','STATUS_CHANGED','ASSIGNED','INFORMATION_REQUESTED','MERCHANT_RESPONSE','INTERNAL_NOTE',
        'EVIDENCE_ADDED','RESOLVED')),
    CONSTRAINT "dispute_events_visibility_check" CHECK ("visibility" IN ('MERCHANT','INTERNAL')),
    CONSTRAINT "dispute_events_internal_note_check" CHECK ("kind" <> 'INTERNAL_NOTE' OR "visibility" = 'INTERNAL')
);
CREATE INDEX "dispute_events_dispute_idx" ON "dispute_events" ("dispute_id", "created_at");
ALTER TABLE "dispute_events" ADD CONSTRAINT "dispute_events_dispute_id_fkey"
    FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispute_events" ADD CONSTRAINT "dispute_events_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "dispute_events_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'dispute history is append-only';
    END IF;
    IF (NEW."dispute_id", NEW."kind", NEW."visibility", NEW."from_status", NEW."to_status", NEW."message", NEW."created_at")
       IS DISTINCT FROM (OLD."dispute_id", OLD."kind", OLD."visibility", OLD."from_status", OLD."to_status", OLD."message", OLD."created_at")
       OR (NEW."actor_user_id" IS NOT NULL AND NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id") THEN
        RAISE EXCEPTION 'dispute history is append-only';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "dispute_events_guard" BEFORE UPDATE OR DELETE ON "dispute_events"
    FOR EACH ROW EXECUTE FUNCTION "dispute_events_guard"();

-- ---------------------------------------------------------------- refunds

CREATE TABLE "refunds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "dispute_id" UUID,
    "refund_reference" TEXT NOT NULL,
    "refund_type" TEXT NOT NULL,
    "amount_base" BIGINT NOT NULL,
    "currency" VARCHAR(10),
    "asset_type" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "source_address" TEXT NOT NULL,
    "destination_address" TEXT NOT NULL,
    "destination_is_original_sender" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "initiated_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "platform_approval_required" BOOLEAN NOT NULL,
    "platform_approved_by_user_id" UUID,
    "platform_approved_at" TIMESTAMPTZ(6),
    "rejected_by_user_id" UUID,
    "rejection_reason" TEXT,
    "cancelled_by_user_id" UUID,
    "provider" TEXT,
    "provider_reference" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "blockchain_transaction_digest" TEXT,
    "blockchain_checkpoint" TEXT,
    "verified_at" TIMESTAMPTZ(6),
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "refunds_amount_check" CHECK ("amount_base" > 0),
    CONSTRAINT "refunds_type_check" CHECK ("refund_type" IN ('FULL','PARTIAL')),
    CONSTRAINT "refunds_status_check" CHECK ("status" IN (
        'REQUESTED','PENDING_APPROVAL','APPROVED','PROCESSING','COMPLETED','FAILED','REJECTED','CANCELLED')),
    CONSTRAINT "refunds_network_check" CHECK ("network" IN ('localnet','devnet','testnet','mainnet')),
    CONSTRAINT "refunds_reason_check" CHECK (length("reason") BETWEEN 10 AND 2000),
    CONSTRAINT "refunds_rejected_check" CHECK (("status" = 'REJECTED') = ("rejection_reason" IS NOT NULL)),
    CONSTRAINT "refunds_failed_check" CHECK ("status" <> 'FAILED' OR "failure_reason" IS NOT NULL),
    -- Completed only with an independently verified transaction.
    CONSTRAINT "refunds_completed_check" CHECK (
        ("status" = 'COMPLETED') = ("completed_at" IS NOT NULL)
        AND ("status" <> 'COMPLETED' OR ("blockchain_transaction_digest" IS NOT NULL AND "verified_at" IS NOT NULL))),
    CONSTRAINT "refunds_approved_check" CHECK (
        "status" NOT IN ('APPROVED','PROCESSING','COMPLETED')
        OR ("approved_at" IS NOT NULL OR "platform_approved_at" IS NOT NULL)),
    CONSTRAINT "refunds_platform_check" CHECK (
        NOT "platform_approval_required" OR "status" NOT IN ('APPROVED','PROCESSING','COMPLETED')
        OR "platform_approved_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "refunds_refund_reference_key" ON "refunds" ("refund_reference");
CREATE UNIQUE INDEX "refunds_blockchain_transaction_digest_key" ON "refunds" ("blockchain_transaction_digest");
CREATE INDEX "refunds_business_idx" ON "refunds" ("business_id", "created_at" DESC);
CREATE INDEX "refunds_payment_idx" ON "refunds" ("payment_id", "status");
CREATE INDEX "refunds_status_idx" ON "refunds" ("status", "created_at" DESC);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_dispute_id_fkey"
    FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_initiated_by_user_id_fkey"
    FOREIGN KEY ("initiated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_approved_by_user_id_fkey"
    FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_platform_approved_by_user_id_fkey"
    FOREIGN KEY ("platform_approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_rejected_by_user_id_fkey"
    FOREIGN KEY ("rejected_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_cancelled_by_user_id_fkey"
    FOREIGN KEY ("cancelled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The refund limit is enforced here as well as in the service. The payment row is locked, so two
-- concurrent requests for one payment are checked one after the other and cannot both pass.
CREATE FUNCTION "refunds_limit_guard"() RETURNS trigger AS $$
DECLARE
    original BIGINT;
    held NUMERIC;
BEGIN
    SELECT "amount_base" INTO original FROM "payments" WHERE "id" = NEW."payment_id" FOR UPDATE;
    IF original IS NULL THEN
        RAISE EXCEPTION 'refund payment not found';
    END IF;
    SELECT COALESCE(SUM("amount_base"), 0) INTO held FROM "refunds"
        WHERE "payment_id" = NEW."payment_id"
          AND "status" IN ('REQUESTED','PENDING_APPROVAL','APPROVED','PROCESSING','COMPLETED');
    IF held + NEW."amount_base" > original THEN
        RAISE EXCEPTION 'refunds would exceed the original payment amount' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "refunds_limit_guard" BEFORE INSERT ON "refunds"
    FOR EACH ROW EXECUTE FUNCTION "refunds_limit_guard"();

CREATE FUNCTION "refunds_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refunds are financial records and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."payment_id", NEW."dispute_id", NEW."refund_reference", NEW."refund_type", NEW."amount_base",
        NEW."currency", NEW."asset_type", NEW."network", NEW."decimals", NEW."source_address", NEW."destination_address",
        NEW."destination_is_original_sender", NEW."reason", NEW."platform_approval_required", NEW."created_at")
       IS DISTINCT FROM (OLD."business_id", OLD."payment_id", OLD."dispute_id", OLD."refund_reference", OLD."refund_type", OLD."amount_base",
        OLD."currency", OLD."asset_type", OLD."network", OLD."decimals", OLD."source_address", OLD."destination_address",
        OLD."destination_is_original_sender", OLD."reason", OLD."platform_approval_required", OLD."created_at")
       OR (NEW."initiated_by_user_id" IS NOT NULL AND NEW."initiated_by_user_id" IS DISTINCT FROM OLD."initiated_by_user_id") THEN
        RAISE EXCEPTION 'refund details cannot be changed; cancel and request a new refund';
    END IF;
    IF OLD."status" IN ('COMPLETED','FAILED','REJECTED','CANCELLED')
       AND (NEW."status", NEW."blockchain_transaction_digest", NEW."verified_at", NEW."completed_at", NEW."failure_reason", NEW."rejection_reason")
       IS DISTINCT FROM (OLD."status", OLD."blockchain_transaction_digest", OLD."verified_at", OLD."completed_at", OLD."failure_reason", OLD."rejection_reason") THEN
        RAISE EXCEPTION 'a finished refund cannot be changed';
    END IF;
    IF OLD."blockchain_transaction_digest" IS NOT NULL
       AND NEW."blockchain_transaction_digest" IS DISTINCT FROM OLD."blockchain_transaction_digest" THEN
        RAISE EXCEPTION 'a recorded refund transaction cannot be replaced';
    END IF;
    IF (OLD."approved_at" IS NOT NULL AND (NEW."approved_at", NEW."approved_by_user_id") IS DISTINCT FROM (OLD."approved_at", OLD."approved_by_user_id")
            AND NEW."approved_by_user_id" IS NOT NULL)
       OR (OLD."platform_approved_at" IS NOT NULL
            AND (NEW."platform_approved_at", NEW."platform_approved_by_user_id") IS DISTINCT FROM (OLD."platform_approved_at", OLD."platform_approved_by_user_id")
            AND NEW."platform_approved_by_user_id" IS NOT NULL) THEN
        RAISE EXCEPTION 'a recorded refund approval cannot be changed';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "refunds_guard" BEFORE UPDATE OR DELETE ON "refunds"
    FOR EACH ROW EXECUTE FUNCTION "refunds_guard"();

CREATE TABLE "refund_status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "refund_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "refund_status_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "refund_status_history_refund_idx" ON "refund_status_history" ("refund_id", "created_at");
ALTER TABLE "refund_status_history" ADD CONSTRAINT "refund_status_history_refund_id_fkey"
    FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_status_history" ADD CONSTRAINT "refund_status_history_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "refund_status_history_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refund history is append-only';
    END IF;
    IF (NEW."refund_id", NEW."from_status", NEW."to_status", NEW."reason", NEW."created_at")
       IS DISTINCT FROM (OLD."refund_id", OLD."from_status", OLD."to_status", OLD."reason", OLD."created_at")
       OR (NEW."actor_user_id" IS NOT NULL AND NEW."actor_user_id" IS DISTINCT FROM OLD."actor_user_id") THEN
        RAISE EXCEPTION 'refund history is append-only';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "refund_status_history_guard" BEFORE UPDATE OR DELETE ON "refund_status_history"
    FOR EACH ROW EXECUTE FUNCTION "refund_status_history_guard"();
