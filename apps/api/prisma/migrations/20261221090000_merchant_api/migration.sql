-- Step 22: merchant API keys, payment links, webhooks, sandbox businesses and API usage records.
-- Secrets are never stored in plain text: API keys as SHA-256 hashes, webhook signing secrets as a
-- hash plus an AES-256-GCM ciphertext (the raw secret is needed to sign deliveries).

-- ---------------------------------------------------------------- sandbox businesses

ALTER TABLE "businesses" ADD COLUMN "is_sandbox" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "businesses" ADD COLUMN "sandbox_of_business_id" UUID;
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_sandbox_link_check"
    CHECK (("is_sandbox" AND "sandbox_of_business_id" IS NOT NULL) OR (NOT "is_sandbox" AND "sandbox_of_business_id" IS NULL));
CREATE UNIQUE INDEX "businesses_sandbox_of_business_id_key" ON "businesses" ("sandbox_of_business_id");
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_sandbox_of_business_id_fkey"
    FOREIGN KEY ("sandbox_of_business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A sandbox business never turns into a real one, and the reverse.
CREATE FUNCTION "businesses_sandbox_guard"() RETURNS trigger AS $$
BEGIN
    IF (NEW."is_sandbox", NEW."sandbox_of_business_id") IS DISTINCT FROM (OLD."is_sandbox", OLD."sandbox_of_business_id") THEN
        RAISE EXCEPTION 'a business cannot move between sandbox and live';
    END IF;
    IF NEW."is_sandbox" AND NEW."verification_status" IS DISTINCT FROM OLD."verification_status" THEN
        RAISE EXCEPTION 'sandbox businesses are never verified';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "businesses_sandbox_guard" BEFORE UPDATE ON "businesses"
    FOR EACH ROW EXECUTE FUNCTION "businesses_sandbox_guard"();

-- ---------------------------------------------------------------- API keys

CREATE TABLE "api_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "hashed_secret" CHAR(64) NOT NULL,
    "environment" TEXT NOT NULL,
    "permissions" TEXT[] NOT NULL,
    "last_used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,
    "revoke_reason" TEXT,
    "rotated_from_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "api_keys_environment_check" CHECK ("environment" IN ('TEST','LIVE')),
    CONSTRAINT "api_keys_name_check" CHECK (length("name") BETWEEN 2 AND 80),
    CONSTRAINT "api_keys_prefix_check" CHECK ("key_prefix" ~ '^sk_(test|live)_[A-Za-z0-9]{12}$'),
    CONSTRAINT "api_keys_permissions_check" CHECK (
        cardinality("permissions") > 0
        AND "permissions" <@ ARRAY['business:read','invoices:read','invoices:write','payment_links:read',
                                   'payment_links:write','payments:read','settlements:read']::TEXT[]),
    CONSTRAINT "api_keys_revoked_check" CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL))
);
CREATE UNIQUE INDEX "api_keys_key_prefix_key" ON "api_keys" ("key_prefix");
CREATE INDEX "api_keys_business_idx" ON "api_keys" ("business_id", "created_at" DESC);
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_revoked_by_user_id_fkey"
    FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_rotated_from_id_fkey"
    FOREIGN KEY ("rotated_from_id") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- TEST keys belong to sandbox businesses and LIVE keys to real ones. The secret hash, environment and
-- business never change; a revoked key stays revoked.
CREATE FUNCTION "api_keys_guard"() RETURNS trigger AS $$
DECLARE
    sandbox BOOLEAN;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "is_sandbox" INTO sandbox FROM "businesses" WHERE "id" = NEW."business_id";
        IF sandbox IS DISTINCT FROM (NEW."environment" = 'TEST') THEN
            RAISE EXCEPTION 'TEST keys belong to sandbox businesses and LIVE keys to live businesses';
        END IF;
        IF NEW."key_prefix" NOT LIKE (CASE WHEN NEW."environment" = 'TEST' THEN 'sk_test_%' ELSE 'sk_live_%' END) THEN
            RAISE EXCEPTION 'key prefix does not match its environment';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."business_id", NEW."key_prefix", NEW."hashed_secret", NEW."environment", NEW."created_at")
       IS DISTINCT FROM (OLD."business_id", OLD."key_prefix", OLD."hashed_secret", OLD."environment", OLD."created_at") THEN
        RAISE EXCEPTION 'API key identity cannot be changed';
    END IF;
    IF OLD."revoked_at" IS NOT NULL AND (NEW."revoked_at", NEW."revoke_reason") IS DISTINCT FROM (OLD."revoked_at", OLD."revoke_reason") THEN
        RAISE EXCEPTION 'a revoked API key cannot be restored';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "api_keys_guard" BEFORE INSERT OR UPDATE ON "api_keys"
    FOR EACH ROW EXECUTE FUNCTION "api_keys_guard"();

-- ---------------------------------------------------------------- payment links

CREATE TABLE "payment_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "currency" VARCHAR(10) NOT NULL,
    "currency_decimals" INTEGER NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "created_by_api_key_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_links_amount_check" CHECK ("amount_minor" > 0),
    CONSTRAINT "payment_links_status_check" CHECK ("status" IN ('ACTIVE','DISABLED')),
    CONSTRAINT "payment_links_title_check" CHECK (length("title") BETWEEN 2 AND 120)
);
CREATE UNIQUE INDEX "payment_links_reference_key" ON "payment_links" ("reference");
CREATE INDEX "payment_links_business_idx" ON "payment_links" ("business_id", "created_at" DESC);
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_currency_fkey"
    FOREIGN KEY ("currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_created_by_api_key_id_fkey"
    FOREIGN KEY ("created_by_api_key_id") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------- webhooks

CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "subscribed_events" TEXT[] NOT NULL,
    "signing_secret_hash" CHAR(64) NOT NULL,
    "signing_secret_encrypted" TEXT NOT NULL,
    "previous_secret_encrypted" TEXT,
    "previous_secret_expires_at" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_success_at" TIMESTAMPTZ(6),
    "last_failure_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_endpoints_status_check" CHECK ("status" IN ('ACTIVE','DISABLED')),
    CONSTRAINT "webhook_endpoints_url_check" CHECK ("url" ~ '^https?://' AND length("url") <= 2048),
    CONSTRAINT "webhook_endpoints_events_check" CHECK (
        cardinality("subscribed_events") > 0
        AND "subscribed_events" <@ ARRAY['invoice.created','invoice.issued','invoice.paid','payment.pending',
            'payment.confirmed','payment.failed','payment_link.created','settlement.quoted','settlement.processing',
            'settlement.completed','settlement.failed','dispute.opened','refund.completed']::TEXT[]),
    CONSTRAINT "webhook_endpoints_previous_check" CHECK (("previous_secret_encrypted" IS NULL) = ("previous_secret_expires_at" IS NULL))
);
CREATE INDEX "webhook_endpoints_business_idx" ON "webhook_endpoints" ("business_id", "status");
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Events are written by backend services only, once per dedupe key, and never change.
CREATE TABLE "merchant_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "merchant_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "merchant_events_dedupe_key_key" ON "merchant_events" ("dedupe_key");
CREATE INDEX "merchant_events_business_idx" ON "merchant_events" ("business_id", "created_at" DESC);
ALTER TABLE "merchant_events" ADD CONSTRAINT "merchant_events_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION "merchant_events_guard"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'webhook events are immutable';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "merchant_events_guard" BEFORE UPDATE ON "merchant_events"
    FOR EACH ROW EXECUTE FUNCTION "merchant_events_guard"();

CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "endpoint_id" UUID NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "response_status" INTEGER,
    "response_body_summary" TEXT,
    "last_error" TEXT,
    "next_retry_at" TIMESTAMPTZ(6),
    "last_attempt_at" TIMESTAMPTZ(6),
    "delivery_status" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_deliveries_status_check" CHECK ("delivery_status" IN ('PENDING','DELIVERING','DELIVERED','FAILED','EXHAUSTED')),
    CONSTRAINT "webhook_deliveries_attempts_check" CHECK ("attempt_count" >= 0),
    CONSTRAINT "webhook_deliveries_summary_check" CHECK ("response_body_summary" IS NULL OR length("response_body_summary") <= 500)
);
CREATE UNIQUE INDEX "webhook_deliveries_event_endpoint_key" ON "webhook_deliveries" ("event_id", "endpoint_id");
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" ("delivery_status", "next_retry_at");
CREATE INDEX "webhook_deliveries_endpoint_idx" ON "webhook_deliveries" ("endpoint_id", "created_at" DESC);
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "merchant_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_id_fkey"
    FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------- API usage

-- One row per public API request: route template, status and timing only. No bodies, no keys.
CREATE TABLE "api_request_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "api_key_id" UUID,
    "business_id" UUID,
    "key_prefix" TEXT,
    "environment" TEXT,
    "method" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "error_code" TEXT,
    "duration_ms" INTEGER NOT NULL,
    "rate_limited" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_request_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "api_request_logs_created_idx" ON "api_request_logs" ("created_at" DESC);
CREATE INDEX "api_request_logs_business_idx" ON "api_request_logs" ("business_id", "created_at" DESC);
CREATE INDEX "api_request_logs_key_idx" ON "api_request_logs" ("api_key_id", "created_at" DESC);
ALTER TABLE "api_request_logs" ADD CONSTRAINT "api_request_logs_api_key_id_fkey"
    FOREIGN KEY ("api_key_id") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "api_request_logs" ADD CONSTRAINT "api_request_logs_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
