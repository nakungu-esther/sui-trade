-- Step 20: transaction monitoring, risk review and screening records.
-- Risk scores are review aids. Nothing in these tables moves, freezes or returns funds.

ALTER TYPE "PlatformRole" ADD VALUE IF NOT EXISTS 'RISK_REVIEWER' BEFORE 'PLATFORM_ADMIN';

-- Rules ------------------------------------------------------------------------------------------
CREATE TABLE "risk_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "rule_name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rule_type" TEXT NOT NULL,
    "configuration" JSONB NOT NULL,
    "severity" TEXT NOT NULL,
    "score_weight" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_rules_type_check" CHECK ("rule_type" IN ('VELOCITY','LARGE_AMOUNT','FAILED_ATTEMPTS','WALLET_CHANGES',
        'PAYOUT_DESTINATION_CHANGES','DUPLICATE_TRANSACTION','UNSUPPORTED_ASSET','FREQUENCY_CHANGE','REPEATED_AMOUNT',
        'UNEXPECTED_SETTLEMENT','VERIFICATION_STATUS','COUNTRY_RISK','WALLET_RISK','SCREENING')),
    CONSTRAINT "risk_rules_severity_check" CHECK ("severity" IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    CONSTRAINT "risk_rules_weight_check" CHECK ("score_weight" BETWEEN 0 AND 100),
    CONSTRAINT "risk_rules_version_check" CHECK ("version" >= 1),
    CONSTRAINT "risk_rules_configuration_object" CHECK (jsonb_typeof("configuration") = 'object')
);
CREATE UNIQUE INDEX "risk_rules_rule_name_key" ON "risk_rules" ("rule_name");
ALTER TABLE "risk_rules" ADD CONSTRAINT "risk_rules_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "risk_rules" ADD CONSTRAINT "risk_rules_updated_by_user_id_fkey"
    FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rules are disabled, never deleted: assessments refer to them by id and version.
CREATE FUNCTION "risk_rules_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'risk rules are retained; disable a rule instead of deleting it';
    END IF;
    IF NEW."rule_type" IS DISTINCT FROM OLD."rule_type" OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'a rule type cannot be changed; create a new rule';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "risk_rules_guard" BEFORE UPDATE OR DELETE ON "risk_rules"
    FOR EACH ROW EXECUTE FUNCTION "risk_rules_guard"();

-- Platform defaults. Starting points for review, not AML standards; tune them with the compliance function.
INSERT INTO "risk_rules" ("rule_name", "description", "rule_type", "configuration", "severity", "score_weight") VALUES
    ('Many payments in a short period', 'More payments for one business within the window than the configured maximum.', 'VELOCITY', '{"windowMinutes": 60, "maxTransactions": 10}', 'MEDIUM', 20),
    ('Payment much larger than usual', 'Payment amount is at least the multiplier times the business''s average confirmed payment in the same asset.', 'LARGE_AMOUNT', '{"multiplier": 5, "minimumHistory": 5, "lookbackDays": 90}', 'MEDIUM', 25),
    ('Repeated failed payments', 'More failed payments for one business within the window than the configured maximum.', 'FAILED_ATTEMPTS', '{"windowMinutes": 60, "maxFailures": 3}', 'MEDIUM', 20),
    ('Repeated wallet changes', 'Receiving wallets added or removed more often within the window than the configured maximum.', 'WALLET_CHANGES', '{"windowDays": 7, "maxChanges": 3, "actions": ["wallet.create", "wallet.delete"]}', 'MEDIUM', 15),
    ('Repeated payout destination changes', 'Payout destinations changed more often within the window than the configured maximum. Payout destinations are not built yet, so this rule has nothing to read until they are.', 'PAYOUT_DESTINATION_CHANGES', '{"windowDays": 7, "maxChanges": 2, "actions": ["payout_destination.created", "payout_destination.updated", "payout_destination.deleted"]}', 'HIGH', 25),
    ('Possible duplicate payment', 'Another confirmed payment for the same invoice, or the same sender, asset and amount within the window.', 'DUPLICATE_TRANSACTION', '{"windowMinutes": 1440}', 'MEDIUM', 20),
    ('Payment in an unsupported asset', 'The paid asset is not an enabled entry in the supported asset registry.', 'UNSUPPORTED_ASSET', '{}', 'HIGH', 40),
    ('Sudden rise in payment frequency', 'Payments per day in the recent period are at least the multiplier times the baseline period.', 'FREQUENCY_CHANGE', '{"recentDays": 7, "baselineDays": 60, "multiplier": 5, "minimumRecent": 10}', 'LOW', 10),
    ('Same amount paid repeatedly', 'The same asset and amount paid to one business several times within the window.', 'REPEATED_AMOUNT', '{"windowDays": 7, "minOccurrences": 5}', 'LOW', 10),
    ('Unexpected settlement activity', 'More settlements in a day than configured, or a payout currency the business has not used before.', 'UNEXPECTED_SETTLEMENT', '{"maxSettlementsPerDay": 10, "flagNewPayoutCurrency": true, "minimumHistory": 3}', 'MEDIUM', 15),
    ('Business not verified', 'The business has not completed manual verification review.', 'VERIFICATION_STATUS', '{}', 'MEDIUM', 20),
    ('Country on review list', 'The business or the invoice buyer is in a country the compliance function listed for review. The list is empty until someone chooses it and records the source.', 'COUNTRY_RISK', '{"countries": [], "source": "Not configured"}', 'HIGH', 30),
    ('Wallet risk indicators', 'The wallet risk provider reported risk indicators for the paying wallet.', 'WALLET_RISK', '{}', 'HIGH', 40),
    ('Screening potential match', 'The latest sanctions screening of the business reported a potential match that is not cleared, or a reviewer confirmed a match.', 'SCREENING', '{}', 'CRITICAL', 60);

-- Screening and wallet-risk results -----------------------------------------------------------
CREATE TABLE "screening_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID,
    "subject_type" TEXT NOT NULL,
    "subject_id" UUID,
    "subject_label" TEXT NOT NULL,
    "payment_id" UUID,
    "check_type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "outcome" TEXT NOT NULL,
    "provider_reference" TEXT,
    "summary" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "screened_at" TIMESTAMPTZ(6) NOT NULL,
    "requested_by_user_id" UUID,
    "review_decision" TEXT,
    "review_reason" TEXT,
    "reviewed_by_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "screening_results_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "screening_results_subject_check" CHECK ("subject_type" IN ('BUSINESS','BENEFICIAL_OWNER','WALLET','TRANSACTION')),
    CONSTRAINT "screening_results_check_type_check" CHECK ("check_type" IN ('SANCTIONS','WALLET_RISK')),
    CONSTRAINT "screening_results_outcome_check" CHECK ("outcome" IN ('CLEAR','POTENTIAL_MATCH','INCONCLUSIVE','UNAVAILABLE')),
    CONSTRAINT "screening_results_review_check" CHECK (
        ("review_decision" IS NULL AND "reviewed_at" IS NULL AND "review_reason" IS NULL)
        OR ("review_decision" IN ('CONFIRMED_MATCH','FALSE_POSITIVE') AND "reviewed_at" IS NOT NULL AND "review_reason" IS NOT NULL
            AND "outcome" IN ('POTENTIAL_MATCH','INCONCLUSIVE'))),
    -- A provider reference proves the provider answered; an unavailable check has none.
    CONSTRAINT "screening_results_reference_check" CHECK ("outcome" = 'UNAVAILABLE' OR "provider_reference" IS NOT NULL)
);
CREATE INDEX "screening_results_business_idx" ON "screening_results" ("business_id", "check_type", "screened_at" DESC);
CREATE INDEX "screening_results_subject_idx" ON "screening_results" ("subject_label", "check_type", "screened_at" DESC);
CREATE INDEX "screening_results_screened_idx" ON "screening_results" ("screened_at" DESC);
ALTER TABLE "screening_results" ADD CONSTRAINT "screening_results_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "screening_results" ADD CONSTRAINT "screening_results_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "screening_results" ADD CONSTRAINT "screening_results_requested_by_user_id_fkey"
    FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "screening_results" ADD CONSTRAINT "screening_results_reviewed_by_user_id_fkey"
    FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "screening_results_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'screening results are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."subject_type", NEW."subject_id", NEW."subject_label", NEW."payment_id", NEW."check_type",
        NEW."provider", NEW."simulated", NEW."outcome", NEW."provider_reference", NEW."summary", NEW."details",
        NEW."screened_at", NEW."requested_by_user_id", NEW."created_at")
       IS DISTINCT FROM
       (OLD."business_id", OLD."subject_type", OLD."subject_id", OLD."subject_label", OLD."payment_id", OLD."check_type",
        OLD."provider", OLD."simulated", OLD."outcome", OLD."provider_reference", OLD."summary", OLD."details",
        OLD."screened_at", OLD."requested_by_user_id", OLD."created_at") THEN
        RAISE EXCEPTION 'provider screening results cannot be changed';
    END IF;
    IF OLD."review_decision" IS NOT NULL THEN
        RAISE EXCEPTION 'a screening review decision is final; screen again for a new result';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "screening_results_guard" BEFORE UPDATE OR DELETE ON "screening_results"
    FOR EACH ROW EXECUTE FUNCTION "screening_results_guard"();

-- Assessments ------------------------------------------------------------------------------------
CREATE TABLE "risk_assessments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "assessment_type" TEXT NOT NULL,
    "payment_id" UUID,
    "settlement_id" UUID,
    "wallet_address" TEXT,
    "risk_score" INTEGER NOT NULL,
    "risk_level" TEXT NOT NULL,
    "risk_factors" JSONB NOT NULL,
    "incomplete_checks" JSONB NOT NULL DEFAULT '[]',
    "thresholds" JSONB NOT NULL,
    "assessment_status" TEXT NOT NULL,
    "supersedes_id" UUID,
    "triggered_by" TEXT NOT NULL DEFAULT 'SYSTEM',
    "triggered_by_user_id" UUID,
    "reason" TEXT,
    "assessed_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_assessments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_assessments_type_check" CHECK ("assessment_type" IN ('BUSINESS','PAYMENT','PAYOUT','WALLET')),
    CONSTRAINT "risk_assessments_score_check" CHECK ("risk_score" BETWEEN 0 AND 100),
    CONSTRAINT "risk_assessments_level_check" CHECK ("risk_level" IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    CONSTRAINT "risk_assessments_status_check" CHECK ("assessment_status" IN
        ('PENDING','ASSESSED','FLAGGED','UNDER_REVIEW','ESCALATED','RESOLVED','FALSE_POSITIVE','CLOSED')),
    CONSTRAINT "risk_assessments_trigger_check" CHECK ("triggered_by" IN ('SYSTEM','REVIEWER')
        AND ("triggered_by" = 'SYSTEM' OR ("triggered_by_user_id" IS NOT NULL AND "reason" IS NOT NULL))),
    CONSTRAINT "risk_assessments_subject_check" CHECK (
        ("assessment_type" = 'BUSINESS' AND "payment_id" IS NULL AND "settlement_id" IS NULL)
        OR ("assessment_type" = 'PAYMENT' AND "payment_id" IS NOT NULL)
        OR ("assessment_type" = 'PAYOUT' AND "settlement_id" IS NOT NULL)
        OR ("assessment_type" = 'WALLET' AND "wallet_address" IS NOT NULL)),
    CONSTRAINT "risk_assessments_factors_array" CHECK (jsonb_typeof("risk_factors") = 'array')
);
CREATE INDEX "risk_assessments_business_idx" ON "risk_assessments" ("business_id", "assessed_at" DESC);
CREATE INDEX "risk_assessments_payment_idx" ON "risk_assessments" ("payment_id", "assessed_at" DESC);
CREATE INDEX "risk_assessments_settlement_idx" ON "risk_assessments" ("settlement_id", "assessed_at" DESC);
CREATE INDEX "risk_assessments_assessed_idx" ON "risk_assessments" ("assessed_at" DESC);
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_supersedes_id_fkey"
    FOREIGN KEY ("supersedes_id") REFERENCES "risk_assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_assessments" ADD CONSTRAINT "risk_assessments_triggered_by_user_id_fkey"
    FOREIGN KEY ("triggered_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An assessment records what was known when it ran. Only its review status moves; reassessment
-- writes a new row that points back to the one it supersedes.
CREATE FUNCTION "risk_assessments_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'risk assessments are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."assessment_type", NEW."payment_id", NEW."settlement_id", NEW."wallet_address",
        NEW."risk_score", NEW."risk_level", NEW."risk_factors", NEW."incomplete_checks", NEW."thresholds",
        NEW."supersedes_id", NEW."triggered_by", NEW."triggered_by_user_id", NEW."reason", NEW."assessed_at", NEW."created_at")
       IS DISTINCT FROM
       (OLD."business_id", OLD."assessment_type", OLD."payment_id", OLD."settlement_id", OLD."wallet_address",
        OLD."risk_score", OLD."risk_level", OLD."risk_factors", OLD."incomplete_checks", OLD."thresholds",
        OLD."supersedes_id", OLD."triggered_by", OLD."triggered_by_user_id", OLD."reason", OLD."assessed_at", OLD."created_at") THEN
        RAISE EXCEPTION 'assessment results cannot be changed; reassess instead';
    END IF;
    IF OLD."assessment_status" = 'CLOSED' AND NEW."assessment_status" <> 'CLOSED' THEN
        RAISE EXCEPTION 'a closed assessment cannot be reopened';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "risk_assessments_guard" BEFORE UPDATE OR DELETE ON "risk_assessments"
    FOR EACH ROW EXECUTE FUNCTION "risk_assessments_guard"();

-- Alerts -------------------------------------------------------------------------------------------
CREATE TABLE "risk_alerts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "assessment_id" UUID,
    "payment_id" UUID,
    "settlement_id" UUID,
    "screening_result_id" UUID,
    "rule_id" UUID,
    "alert_type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "dedupe_key" TEXT NOT NULL,
    "assigned_to_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_user_id" UUID,
    "resolution_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_alerts_severity_check" CHECK ("severity" IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    CONSTRAINT "risk_alerts_status_check" CHECK ("status" IN ('OPEN','UNDER_REVIEW','RESOLVED','FALSE_POSITIVE')),
    CONSTRAINT "risk_alerts_resolution_check" CHECK (
        ("status" IN ('OPEN','UNDER_REVIEW') AND "resolved_at" IS NULL)
        OR ("status" IN ('RESOLVED','FALSE_POSITIVE') AND "resolved_at" IS NOT NULL AND "resolution_reason" IS NOT NULL))
);
-- One open alert per rule and subject: a repeated assessment does not pile up duplicates.
CREATE UNIQUE INDEX "risk_alerts_open_dedupe_key" ON "risk_alerts" ("dedupe_key") WHERE "status" IN ('OPEN','UNDER_REVIEW');
CREATE INDEX "risk_alerts_business_idx" ON "risk_alerts" ("business_id", "status");
CREATE INDEX "risk_alerts_status_idx" ON "risk_alerts" ("status", "severity", "created_at" DESC);
CREATE INDEX "risk_alerts_payment_idx" ON "risk_alerts" ("payment_id");
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_assessment_id_fkey"
    FOREIGN KEY ("assessment_id") REFERENCES "risk_assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_payment_id_fkey"
    FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_screening_result_id_fkey"
    FOREIGN KEY ("screening_result_id") REFERENCES "screening_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_rule_id_fkey"
    FOREIGN KEY ("rule_id") REFERENCES "risk_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_assigned_to_user_id_fkey"
    FOREIGN KEY ("assigned_to_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "risk_alerts" ADD CONSTRAINT "risk_alerts_resolved_by_user_id_fkey"
    FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "risk_alerts_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'risk alerts are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."assessment_id", NEW."payment_id", NEW."settlement_id", NEW."screening_result_id", NEW."rule_id",
        NEW."alert_type", NEW."severity", NEW."description", NEW."dedupe_key", NEW."created_at")
       IS DISTINCT FROM
       (OLD."business_id", OLD."assessment_id", OLD."payment_id", OLD."settlement_id", OLD."screening_result_id", OLD."rule_id",
        OLD."alert_type", OLD."severity", OLD."description", OLD."dedupe_key", OLD."created_at") THEN
        RAISE EXCEPTION 'alert facts cannot be changed';
    END IF;
    IF OLD."status" IN ('RESOLVED','FALSE_POSITIVE') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
        RAISE EXCEPTION 'a resolved alert cannot be reopened';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "risk_alerts_guard" BEFORE UPDATE OR DELETE ON "risk_alerts"
    FOR EACH ROW EXECUTE FUNCTION "risk_alerts_guard"();

-- Cases --------------------------------------------------------------------------------------------
CREATE TABLE "risk_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "business_id" UUID NOT NULL,
    "alert_id" UUID NOT NULL,
    "case_status" TEXT NOT NULL DEFAULT 'UNDER_REVIEW',
    "assigned_reviewer_id" UUID,
    "review_notes" TEXT,
    "decision" TEXT,
    "decision_reason" TEXT,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "overdue_notified_at" TIMESTAMPTZ(6),
    "opened_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_cases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_cases_status_check" CHECK ("case_status" IN ('UNDER_REVIEW','ESCALATED','RESOLVED','FALSE_POSITIVE','CLOSED')),
    CONSTRAINT "risk_cases_decision_check" CHECK ("decision" IS NULL OR "decision" IN ('CLEARED','FALSE_POSITIVE','RESTRICTED','REFERRED')),
    CONSTRAINT "risk_cases_decided_check" CHECK (
        ("decision" IS NULL AND "decided_at" IS NULL AND "case_status" IN ('UNDER_REVIEW','ESCALATED'))
        OR ("decision" IS NOT NULL AND "decided_at" IS NOT NULL AND "decision_reason" IS NOT NULL
            AND "case_status" IN ('RESOLVED','FALSE_POSITIVE','CLOSED')))
);
CREATE UNIQUE INDEX "risk_cases_alert_id_key" ON "risk_cases" ("alert_id");
CREATE INDEX "risk_cases_status_idx" ON "risk_cases" ("case_status", "due_at");
CREATE INDEX "risk_cases_business_idx" ON "risk_cases" ("business_id", "created_at" DESC);
CREATE INDEX "risk_cases_reviewer_idx" ON "risk_cases" ("assigned_reviewer_id", "case_status");
ALTER TABLE "risk_cases" ADD CONSTRAINT "risk_cases_business_id_fkey"
    FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_cases" ADD CONSTRAINT "risk_cases_alert_id_fkey"
    FOREIGN KEY ("alert_id") REFERENCES "risk_alerts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_cases" ADD CONSTRAINT "risk_cases_assigned_reviewer_id_fkey"
    FOREIGN KEY ("assigned_reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "risk_cases" ADD CONSTRAINT "risk_cases_decided_by_user_id_fkey"
    FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "risk_cases" ADD CONSTRAINT "risk_cases_opened_by_user_id_fkey"
    FOREIGN KEY ("opened_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "risk_cases_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'risk cases are retained and cannot be deleted';
    END IF;
    IF (NEW."business_id", NEW."alert_id", NEW."created_at", NEW."opened_by_user_id")
       IS DISTINCT FROM (OLD."business_id", OLD."alert_id", OLD."created_at", OLD."opened_by_user_id") THEN
        RAISE EXCEPTION 'case subject cannot be changed';
    END IF;
    IF OLD."case_status" = 'CLOSED' AND (NEW."case_status", NEW."decision", NEW."decision_reason", NEW."review_notes")
       IS DISTINCT FROM (OLD."case_status", OLD."decision", OLD."decision_reason", OLD."review_notes") THEN
        RAISE EXCEPTION 'a closed case cannot be changed';
    END IF;
    IF OLD."decision" IS NOT NULL AND (NEW."decision", NEW."decision_reason", NEW."decided_at", NEW."decided_by_user_id")
       IS DISTINCT FROM (OLD."decision", OLD."decision_reason", OLD."decided_at", OLD."decided_by_user_id") THEN
        RAISE EXCEPTION 'a case decision cannot be changed; open a new case';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "risk_cases_guard" BEFORE UPDATE OR DELETE ON "risk_cases"
    FOR EACH ROW EXECUTE FUNCTION "risk_cases_guard"();

CREATE TABLE "risk_case_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "case_id" UUID NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "previous_status" TEXT,
    "new_status" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_case_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "risk_case_history_case_idx" ON "risk_case_history" ("case_id", "created_at");
ALTER TABLE "risk_case_history" ADD CONSTRAINT "risk_case_history_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "risk_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "risk_case_history" ADD CONSTRAINT "risk_case_history_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Case history is append-only. Actor ids may be cleared only by the user foreign key.
CREATE FUNCTION "risk_case_history_guard"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'case history is append-only';
    END IF;
    IF (NEW."case_id", NEW."action", NEW."previous_status", NEW."new_status", NEW."notes", NEW."created_at")
       IS DISTINCT FROM (OLD."case_id", OLD."action", OLD."previous_status", OLD."new_status", OLD."notes", OLD."created_at")
       OR (NEW."actor_id" IS NOT NULL AND NEW."actor_id" IS DISTINCT FROM OLD."actor_id") THEN
        RAISE EXCEPTION 'case history is append-only';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "risk_case_history_guard" BEFORE UPDATE OR DELETE ON "risk_case_history"
    FOR EACH ROW EXECUTE FUNCTION "risk_case_history_guard"();
