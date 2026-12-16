import {
  assessmentTypes,
  caseDecisions,
  caseStatuses,
  riskLevels,
  ruleTypes,
  screeningReviewDecisions,
  type RuleType,
} from "@suitrade/shared";
import { z } from "zod";

/**
 * Rule configuration schemas. Every rule type has a strict schema with bounded numbers, so a stored
 * configuration can always be evaluated and an administrator cannot save a meaningless threshold.
 * The bounds keep evaluation cheap (look-back windows never exceed 90 days); they are not AML standards.
 */

const minutes = z.number().int().min(1).max(60 * 24 * 7);
const days = z.number().int().min(1).max(90);
const count = z.number().int().min(1).max(10_000);
const multiplier = z.number().int().min(2).max(1000);

const auditActions = z
  .array(z.string().trim().regex(/^[a-z_]+\.[a-z_]+$/, { error: "Use audit action names such as wallet.create" }))
  .min(1)
  .max(20);

export const ruleConfigurationSchemas = {
  VELOCITY: z.strictObject({ windowMinutes: minutes, maxTransactions: count }),
  LARGE_AMOUNT: z.strictObject({ multiplier, minimumHistory: z.number().int().min(3).max(10_000), lookbackDays: days }),
  FAILED_ATTEMPTS: z.strictObject({ windowMinutes: minutes, maxFailures: count }),
  WALLET_CHANGES: z.strictObject({ windowDays: days, maxChanges: count, actions: auditActions }),
  PAYOUT_DESTINATION_CHANGES: z.strictObject({ windowDays: days, maxChanges: count, actions: auditActions }),
  DUPLICATE_TRANSACTION: z.strictObject({ windowMinutes: minutes }),
  UNSUPPORTED_ASSET: z.strictObject({}),
  FREQUENCY_CHANGE: z
    .strictObject({ recentDays: z.number().int().min(1).max(30), baselineDays: days, multiplier, minimumRecent: count })
    .refine((value) => value.baselineDays > value.recentDays, { error: "baselineDays must be longer than recentDays" }),
  REPEATED_AMOUNT: z.strictObject({ windowDays: days, minOccurrences: z.number().int().min(2).max(10_000) }),
  UNEXPECTED_SETTLEMENT: z.strictObject({
    maxSettlementsPerDay: count,
    flagNewPayoutCurrency: z.boolean(),
    minimumHistory: z.number().int().min(1).max(10_000),
  }),
  VERIFICATION_STATUS: z.strictObject({}),
  COUNTRY_RISK: z.strictObject({
    /** ISO 3166-1 alpha-2 codes chosen by the platform's compliance function. Empty means the rule never matches. */
    countries: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)).max(250),
    source: z.string().trim().max(300),
  }),
  WALLET_RISK: z.strictObject({}),
  SCREENING: z.strictObject({}),
} satisfies Record<RuleType, z.ZodType>;

export type RuleConfiguration<T extends RuleType> = z.infer<(typeof ruleConfigurationSchemas)[T]>;

export function parseRuleConfiguration<T extends RuleType>(type: T, value: unknown): RuleConfiguration<T> {
  return ruleConfigurationSchemas[type].parse(value) as RuleConfiguration<T>;
}

const reason = z.string().trim().min(10, { error: "Give a reason of at least 10 characters" }).max(2000);
const notes = z.string().trim().max(4000);

export const createRiskRuleSchema = z.strictObject({
  ruleName: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(1000),
  ruleType: z.enum(ruleTypes),
  configuration: z.record(z.string(), z.unknown()),
  severity: z.enum(riskLevels),
  scoreWeight: z.number().int().min(0).max(100),
  enabled: z.boolean().default(true),
  reason,
});

export const updateRiskRuleSchema = z
  .strictObject({
    description: z.string().trim().min(10).max(1000).optional(),
    configuration: z.record(z.string(), z.unknown()).optional(),
    severity: z.enum(riskLevels).optional(),
    scoreWeight: z.number().int().min(0).max(100).optional(),
    enabled: z.boolean().optional(),
    reason,
  })
  .refine((value) => Object.keys(value).some((key) => key !== "reason"), { error: "Change at least one field" });

export const disableRiskRuleSchema = z.strictObject({ reason });

const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date());

const listBase = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  businessId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

export const riskAlertQuerySchema = z.object({
  ...listBase,
  severity: z.enum(riskLevels).optional(),
  status: z.enum(["OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE"]).optional(),
  reference: z.string().trim().min(3).max(120).optional(),
});

export const riskAssessmentQuerySchema = z.object({
  ...listBase,
  assessmentType: z.enum(assessmentTypes).optional(),
  riskLevel: z.enum(riskLevels).optional(),
  reference: z.string().trim().min(3).max(120).optional(),
});

export const riskCaseQuerySchema = z.object({
  ...listBase,
  status: z.enum(caseStatuses).optional(),
  assignedToMe: z.enum(["true", "false"]).optional(),
});

export const screeningResultQuerySchema = z.object({
  ...listBase,
  outcome: z.enum(["CLEAR", "POTENTIAL_MATCH", "INCONCLUSIVE", "UNAVAILABLE"]).optional(),
  pendingReview: z.enum(["true", "false"]).optional(),
});

export const reassessSchema = z.strictObject({ reason });

export const createRiskCaseSchema = z.strictObject({
  alertId: z.uuid(),
  notes: notes.optional(),
  assignToUserId: z.uuid().optional(),
});

/** Status changes need a reason. Resolution has its own endpoint because it records a decision. */
export const updateRiskCaseSchema = z
  .strictObject({
    status: z.enum(["UNDER_REVIEW", "ESCALATED", "CLOSED"]).optional(),
    notes: notes.optional(),
    reason: reason.optional(),
  })
  .refine((value) => value.status !== undefined || value.notes !== undefined, { error: "Change the status or add notes" })
  .refine((value) => value.status === undefined || value.reason !== undefined, {
    error: "A status change needs a reason",
    path: ["reason"],
  });

export const assignRiskCaseSchema = z.strictObject({ reviewerId: z.uuid(), reason });

export const resolveRiskCaseSchema = z.strictObject({ decision: z.enum(caseDecisions), reason });

export const screenWalletSchema = z.strictObject({
  walletAddress: z.string().trim().toLowerCase().regex(/^0x[0-9a-f]{64}$/, { error: "Enter a full Sui address (0x followed by 64 hex characters)" }),
  network: z.enum(["testnet", "mainnet", "devnet"]),
  businessId: z.uuid().optional(),
});

export const reviewScreeningSchema = z.strictObject({ decision: z.enum(screeningReviewDecisions), reason });

export type CreateRiskRuleInput = z.infer<typeof createRiskRuleSchema>;
export type UpdateRiskRuleInput = z.infer<typeof updateRiskRuleSchema>;
export type RiskAlertQuery = z.infer<typeof riskAlertQuerySchema>;
export type RiskAssessmentQuery = z.infer<typeof riskAssessmentQuerySchema>;
export type RiskCaseQuery = z.infer<typeof riskCaseQuerySchema>;
export type ScreeningResultQuery = z.infer<typeof screeningResultQuerySchema>;
export type CreateRiskCaseInput = z.infer<typeof createRiskCaseSchema>;
export type UpdateRiskCaseInput = z.infer<typeof updateRiskCaseSchema>;
export type ResolveRiskCaseInput = z.infer<typeof resolveRiskCaseSchema>;
export type ScreenWalletInput = z.infer<typeof screenWalletSchema>;
