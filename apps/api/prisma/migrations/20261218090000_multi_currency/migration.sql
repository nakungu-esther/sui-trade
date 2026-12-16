-- Step 18: currency registry, exchange rates, exchange quotes, settlement conversion fields.

-- Currency registry ---------------------------------------------------------------------------
CREATE TABLE "currencies" (
    "code" VARCHAR(10) NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "currencies_pkey" PRIMARY KEY ("code"),
    CONSTRAINT "currencies_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9]{2,9}$'),
    CONSTRAINT "currencies_fiat_iso_code" CHECK ("type" <> 'FIAT' OR "code" ~ '^[A-Z]{3}$'),
    CONSTRAINT "currencies_decimals_range" CHECK ("decimals" BETWEEN 0 AND 18),
    CONSTRAINT "currencies_type" CHECK ("type" IN ('FIAT', 'DIGITAL'))
);
ALTER TABLE "currencies" ADD CONSTRAINT "currencies_updated_by_user_id_fkey"
    FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Decimal places follow the amounts already used by invoices (UGX, TZS and RWF in whole units).
INSERT INTO "currencies" ("code", "name", "symbol", "decimals", "type") VALUES
    ('UGX', 'Ugandan shilling', 'USh', 0, 'FIAT'),
    ('USD', 'US dollar', '$', 2, 'FIAT'),
    ('EUR', 'Euro', '€', 2, 'FIAT'),
    ('GBP', 'Pound sterling', '£', 2, 'FIAT'),
    ('KES', 'Kenyan shilling', 'KSh', 2, 'FIAT'),
    ('TZS', 'Tanzanian shilling', 'TSh', 0, 'FIAT'),
    ('RWF', 'Rwandan franc', 'FRw', 0, 'FIAT'),
    ('ZAR', 'South African rand', 'R', 2, 'FIAT'),
    ('NGN', 'Nigerian naira', '₦', 2, 'FIAT'),
    ('SUI', 'Sui', 'SUI', 9, 'DIGITAL');

-- Which registry currency a supported on-chain asset is priced as. Set explicitly by an operator;
-- a token's symbol never establishes this.
ALTER TABLE "supported_assets" ADD COLUMN "currency_code" VARCHAR(10);
ALTER TABLE "supported_assets" ADD CONSTRAINT "supported_assets_currency_code_fkey"
    FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exchange rates ------------------------------------------------------------------------------
CREATE TABLE "exchange_rates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "base_currency" VARCHAR(10) NOT NULL,
    "quote_currency" VARCHAR(10) NOT NULL,
    "rate" NUMERIC(38, 18) NOT NULL,
    "provider" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "source_reference" TEXT,
    "effective_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_by_user_id" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,
    "revocation_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "exchange_rates_positive" CHECK ("rate" > 0),
    CONSTRAINT "exchange_rates_distinct_pair" CHECK ("base_currency" <> "quote_currency"),
    CONSTRAINT "exchange_rates_window" CHECK ("expires_at" > "effective_at"),
    CONSTRAINT "exchange_rates_status" CHECK ("status" IN ('ACTIVE', 'REVOKED')),
    CONSTRAINT "exchange_rates_revocation" CHECK ("status" <> 'REVOKED' OR ("revoked_at" IS NOT NULL AND "revocation_reason" IS NOT NULL))
);
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_base_currency_fkey"
    FOREIGN KEY ("base_currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_quote_currency_fkey"
    FOREIGN KEY ("quote_currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_revoked_by_user_id_fkey"
    FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "exchange_rates_pair_effective_idx" ON "exchange_rates" ("base_currency", "quote_currency", "effective_at" DESC);

-- A recorded rate is evidence for every quote made from it: its values never change and it is never
-- deleted. Only revocation (status, revoked_*) and user-deletion nulling are allowed.
CREATE FUNCTION "exchange_rates_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'exchange rates are retained and cannot be deleted';
    END IF;
    IF (NEW."base_currency", NEW."quote_currency", NEW."rate", NEW."provider", NEW."simulated", NEW."source_reference",
        NEW."effective_at", NEW."expires_at", NEW."created_at")
       IS DISTINCT FROM
       (OLD."base_currency", OLD."quote_currency", OLD."rate", OLD."provider", OLD."simulated", OLD."source_reference",
        OLD."effective_at", OLD."expires_at", OLD."created_at") THEN
        RAISE EXCEPTION 'exchange rate values cannot be changed';
    END IF;
    IF OLD."status" = 'REVOKED' AND NEW."status" <> 'REVOKED' THEN
        RAISE EXCEPTION 'a revoked exchange rate cannot be reinstated';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "exchange_rates_guard" BEFORE UPDATE OR DELETE ON "exchange_rates"
    FOR EACH ROW EXECUTE FUNCTION "exchange_rates_guard"();

-- Exchange quotes -----------------------------------------------------------------------------
CREATE TABLE "exchange_quotes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "created_by_user_id" UUID,
    "purpose" TEXT NOT NULL,
    "invoice_id" UUID,
    "source_currency" VARCHAR(10) NOT NULL,
    "source_decimals" INTEGER NOT NULL,
    "target_currency" VARCHAR(10) NOT NULL,
    "target_decimals" INTEGER NOT NULL,
    "source_amount_minor" BIGINT NOT NULL,
    "exchange_rate_id" UUID NOT NULL,
    "rate" NUMERIC(38, 18) NOT NULL,
    "rate_effective_at" TIMESTAMPTZ(6) NOT NULL,
    "target_amount_minor" BIGINT NOT NULL,
    "fee_basis_points" INTEGER NOT NULL,
    "fee_amount_minor" BIGINT NOT NULL,
    "total_amount_minor" BIGINT NOT NULL,
    "provider" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "used_at" TIMESTAMPTZ(6),
    "used_for" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "exchange_quotes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "exchange_quotes_purpose" CHECK ("purpose" IN ('PREVIEW', 'PAYMENT', 'PAYOUT')),
    CONSTRAINT "exchange_quotes_status" CHECK ("status" IN ('ACTIVE', 'USED', 'CANCELLED')),
    CONSTRAINT "exchange_quotes_distinct_pair" CHECK ("source_currency" <> "target_currency"),
    CONSTRAINT "exchange_quotes_amounts" CHECK (
        "source_amount_minor" > 0 AND "target_amount_minor" > 0 AND "fee_amount_minor" >= 0 AND "total_amount_minor" > 0 AND "rate" > 0
    ),
    CONSTRAINT "exchange_quotes_fee_bps" CHECK ("fee_basis_points" BETWEEN 0 AND 10000),
    -- Payer-side quotes add the fee; payout quotes deduct it.
    CONSTRAINT "exchange_quotes_total" CHECK (
        ("purpose" = 'PAYOUT' AND "total_amount_minor" = "target_amount_minor" - "fee_amount_minor")
        OR ("purpose" <> 'PAYOUT' AND "total_amount_minor" = "target_amount_minor" + "fee_amount_minor")
    ),
    CONSTRAINT "exchange_quotes_expiry" CHECK ("expires_at" > "created_at"),
    CONSTRAINT "exchange_quotes_used" CHECK ("status" <> 'USED' OR ("used_at" IS NOT NULL AND "used_for" IS NOT NULL))
);
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_source_currency_fkey"
    FOREIGN KEY ("source_currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_target_currency_fkey"
    FOREIGN KEY ("target_currency") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "exchange_quotes" ADD CONSTRAINT "exchange_quotes_exchange_rate_id_fkey"
    FOREIGN KEY ("exchange_rate_id") REFERENCES "exchange_rates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "exchange_quotes_business_created_idx" ON "exchange_quotes" ("business_id", "created_at" DESC);
CREATE INDEX "exchange_quotes_invoice_idx" ON "exchange_quotes" ("invoice_id");

-- Quoted values are what a payer or payee agreed to. They never change; a quote is only used once
-- (ACTIVE -> USED) or cancelled, and is kept for audit and reconciliation.
CREATE FUNCTION "exchange_quotes_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'exchange quotes are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."purpose", NEW."invoice_id", NEW."source_currency", NEW."source_decimals", NEW."target_currency",
        NEW."target_decimals", NEW."source_amount_minor", NEW."exchange_rate_id", NEW."rate", NEW."rate_effective_at",
        NEW."target_amount_minor", NEW."fee_basis_points", NEW."fee_amount_minor", NEW."total_amount_minor", NEW."provider",
        NEW."simulated", NEW."expires_at", NEW."created_at")
       IS DISTINCT FROM
       (OLD."business_id", OLD."purpose", OLD."invoice_id", OLD."source_currency", OLD."source_decimals", OLD."target_currency",
        OLD."target_decimals", OLD."source_amount_minor", OLD."exchange_rate_id", OLD."rate", OLD."rate_effective_at",
        OLD."target_amount_minor", OLD."fee_basis_points", OLD."fee_amount_minor", OLD."total_amount_minor", OLD."provider",
        OLD."simulated", OLD."expires_at", OLD."created_at") THEN
        RAISE EXCEPTION 'quoted values cannot be changed';
    END IF;
    IF OLD."status" <> 'ACTIVE' AND NEW."status" <> OLD."status" THEN
        RAISE EXCEPTION 'a used or cancelled quote cannot change status';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "exchange_quotes_guard" BEFORE UPDATE OR DELETE ON "exchange_quotes"
    FOR EACH ROW EXECUTE FUNCTION "exchange_quotes_guard"();

-- Settlement conversion fields ----------------------------------------------------------------
ALTER TABLE "settlements" ADD COLUMN "invoice_currency" CHAR(3);
ALTER TABLE "settlements" ADD COLUMN "invoice_amount_minor" BIGINT;
ALTER TABLE "settlements" ADD COLUMN "exchange_quote_id" UUID;
ALTER TABLE "settlements" ADD COLUMN "net_payout_minor" BIGINT;
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_exchange_quote_id_fkey"
    FOREIGN KEY ("exchange_quote_id") REFERENCES "exchange_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "settlements_exchange_quote_id_key" ON "settlements" ("exchange_quote_id");
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_net_payout_non_negative"
    CHECK ("net_payout_minor" IS NULL OR "net_payout_minor" >= 0);
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_invoice_amount_positive"
    CHECK ("invoice_amount_minor" IS NULL OR "invoice_amount_minor" > 0);
