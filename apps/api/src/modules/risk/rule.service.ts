import { ruleAppliesTo, type RiskLevel, type RuleType } from "@suitrade/shared";
import type { RiskRuleRecord } from "@suitrade/types";
import { ruleConfigurationSchemas, type CreateRiskRuleInput, type UpdateRiskRuleInput } from "@suitrade/validation";
import type { Prisma, RiskRule } from "../../../generated/prisma/client";
import { AppError } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";

/**
 * Risk rules. Only platform administrators change them. Every configuration is validated against its
 * rule type's schema; every change bumps the version and is audited with the previous values, so an
 * old assessment can always be explained by the rule version it recorded.
 */

export function toRuleRecord(rule: RiskRule): RiskRuleRecord {
  const type = rule.ruleType as RuleType;
  return {
    id: rule.id,
    ruleName: rule.ruleName,
    description: rule.description,
    ruleType: type,
    configuration: rule.configuration as Record<string, unknown>,
    severity: rule.severity as RiskLevel,
    scoreWeight: rule.scoreWeight,
    enabled: rule.enabled,
    version: rule.version,
    appliesTo: ruleAppliesTo[type] ?? [],
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

function validConfiguration(type: RuleType, configuration: unknown): Prisma.InputJsonValue {
  const parsed = ruleConfigurationSchemas[type].safeParse(configuration);
  if (!parsed.success) {
    throw new AppError(422, "INVALID_RULE_CONFIGURATION", "The configuration does not match this rule type", parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
  }
  return parsed.data as Prisma.InputJsonValue;
}

function snapshot(rule: RiskRule) {
  return { configuration: rule.configuration, severity: rule.severity, scoreWeight: rule.scoreWeight, enabled: rule.enabled, version: rule.version, description: rule.description };
}

export async function listRules() {
  const rules = await prisma.riskRule.findMany({ orderBy: [{ enabled: "desc" }, { ruleName: "asc" }] });
  return rules.map(toRuleRecord);
}

export async function createRule(input: CreateRiskRuleInput, actorId: string, meta: RequestMeta) {
  const configuration = validConfiguration(input.ruleType, input.configuration);
  try {
    const rule = await prisma.$transaction(async (tx) => {
      const created = await tx.riskRule.create({
        data: {
          ruleName: input.ruleName,
          description: input.description,
          ruleType: input.ruleType,
          configuration,
          severity: input.severity,
          scoreWeight: input.scoreWeight,
          enabled: input.enabled,
          createdByUserId: actorId,
          updatedByUserId: actorId,
        },
      });
      await tx.auditLog.create({
        data: { actorUserId: actorId, action: "risk.rule_created", entityType: "risk_rule", entityId: created.id, metadata: { reason: input.reason, after: snapshot(created) } as Prisma.InputJsonValue, ipAddress: meta.ipAddress },
      });
      return created;
    });
    return toRuleRecord(rule);
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") throw new AppError(409, "RULE_NAME_TAKEN", "A rule with this name already exists");
    throw error;
  }
}

export async function updateRule(ruleId: string, input: UpdateRiskRuleInput, actorId: string, meta: RequestMeta) {
  const current = await prisma.riskRule.findUnique({ where: { id: ruleId } });
  if (!current) throw new AppError(404, "NOT_FOUND", "Rule not found");
  const configuration = input.configuration === undefined ? undefined : validConfiguration(current.ruleType as RuleType, input.configuration);
  const rule = await prisma.$transaction(async (tx) => {
    // Version check: a concurrent edit makes this update miss instead of silently overwriting it.
    const moved = await tx.riskRule.updateMany({
      where: { id: ruleId, version: current.version },
      data: {
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(configuration !== undefined ? { configuration } : {}),
        ...(input.severity !== undefined ? { severity: input.severity } : {}),
        ...(input.scoreWeight !== undefined ? { scoreWeight: input.scoreWeight } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        version: current.version + 1,
        updatedByUserId: actorId,
      },
    });
    if (moved.count === 0) throw new AppError(409, "RULE_CHANGED", "The rule changed. Reload and try again.");
    const updated = await tx.riskRule.findUniqueOrThrow({ where: { id: ruleId } });
    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: input.enabled === false ? "risk.rule_disabled" : "risk.rule_updated",
        entityType: "risk_rule",
        entityId: ruleId,
        metadata: { reason: input.reason, before: snapshot(current), after: snapshot(updated) } as Prisma.InputJsonValue,
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  return toRuleRecord(rule);
}
