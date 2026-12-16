-- Security hardening: per-account sign-in throttling, password reset tokens, account lifecycle
-- timestamps, richer audit context, and append-only audit logs.

ALTER TABLE "users"
  ADD COLUMN "password_changed_at" TIMESTAMPTZ(6),
  ADD COLUMN "deactivated_at" TIMESTAMPTZ(6);

-- Keyed by a hash of the normalized email, so unknown emails are throttled the same way as real
-- accounts and the table never stores an address.
CREATE TABLE "login_throttles" (
  "key_hash" TEXT NOT NULL,
  "failures" INTEGER NOT NULL DEFAULT 0,
  "window_started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "locked_until" TIMESTAMPTZ(6),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "login_throttles_pkey" PRIMARY KEY ("key_hash"),
  CONSTRAINT "login_throttles_failures_check" CHECK ("failures" >= 0)
);
CREATE INDEX "login_throttles_updated_at_idx" ON "login_throttles"("updated_at");

-- Only the SHA-256 of a reset token is stored. Tokens are single use and short lived.
CREATE TABLE "password_reset_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "used_at" TIMESTAMPTZ(6),
  "ip_address" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");
CREATE INDEX "password_reset_tokens_expires_at_idx" ON "password_reset_tokens"("expires_at");

-- Audit context. business_id has no foreign key on purpose: audit rows outlive the records they describe.
ALTER TABLE "audit_logs"
  ADD COLUMN "request_id" TEXT,
  ADD COLUMN "user_agent" TEXT,
  ADD COLUMN "business_id" UUID;
CREATE INDEX "audit_logs_business_id_created_at_idx" ON "audit_logs"("business_id", "created_at");
CREATE INDEX "audit_logs_request_id_idx" ON "audit_logs"("request_id");

UPDATE "audit_logs"
SET "business_id" = ("metadata"->>'businessId')::uuid
WHERE "metadata" ? 'businessId'
  AND ("metadata"->>'businessId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

UPDATE "audit_logs"
SET "business_id" = "entity_id"::uuid
WHERE "business_id" IS NULL
  AND "entity_type" = 'business'
  AND "entity_id" ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

-- Append-only audit log. Rows cannot be deleted or edited. The one permitted change is the
-- foreign key clearing actor_user_id when a user row is removed (ON DELETE SET NULL).
-- TRUNCATE is not blocked by row triggers; restrict it with database roles in production.
CREATE FUNCTION "audit_logs_append_only"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."actor_user_id" IS NULL AND OLD."actor_user_id" IS NOT NULL
     AND (to_jsonb(NEW) - 'actor_user_id') = (to_jsonb(OLD) - 'actor_user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_append_only"();
