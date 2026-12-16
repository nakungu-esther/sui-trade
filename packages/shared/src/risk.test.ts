import { describe, expect, it } from "vitest";
import {
  canTransitionAssessment,
  canTransitionCase,
  caseStatuses,
  levelForScore,
  ruleAppliesTo,
  ruleTypes,
  scoreFactors,
} from "./risk";

describe("risk scoring", () => {
  it("bands scores with configurable thresholds", () => {
    expect(levelForScore(0)).toBe("LOW");
    expect(levelForScore(24)).toBe("LOW");
    expect(levelForScore(25)).toBe("MEDIUM");
    expect(levelForScore(50)).toBe("HIGH");
    expect(levelForScore(75)).toBe("CRITICAL");
    expect(levelForScore(30, { medium: 10, high: 20, critical: 30 })).toBe("CRITICAL");
  });

  it("sums triggered weights only, caps at 100, and takes the most severe triggered rule", () => {
    const result = scoreFactors([
      { outcome: "TRIGGERED", points: 10, severity: "LOW" },
      { outcome: "TRIGGERED", points: 5, severity: "HIGH" },
      { outcome: "NOT_TRIGGERED", points: 0, severity: "CRITICAL" },
      { outcome: "UNAVAILABLE", points: 0, severity: "CRITICAL" },
    ]);
    expect(result).toEqual({ riskScore: 15, riskLevel: "HIGH", triggered: 2, unavailable: 1 });
    const capped = scoreFactors([
      { outcome: "TRIGGERED", points: 80, severity: "LOW" },
      { outcome: "TRIGGERED", points: 80, severity: "LOW" },
    ]);
    expect(capped.riskScore).toBe(100);
    expect(capped.riskLevel).toBe("CRITICAL");
  });

  it("never treats an unavailable check as a clean result: it is counted separately", () => {
    const result = scoreFactors([{ outcome: "UNAVAILABLE", points: 0, severity: "CRITICAL" }]);
    expect(result.riskScore).toBe(0);
    expect(result.unavailable).toBe(1);
  });
});

describe("risk workflow", () => {
  it("allows only the documented case transitions; CLOSED is final", () => {
    expect(canTransitionCase("UNDER_REVIEW", "ESCALATED")).toBe(true);
    expect(canTransitionCase("ESCALATED", "UNDER_REVIEW")).toBe(true);
    expect(canTransitionCase("RESOLVED", "UNDER_REVIEW")).toBe(false);
    expect(canTransitionCase("FALSE_POSITIVE", "CLOSED")).toBe(true);
    expect(canTransitionCase("UNDER_REVIEW", "CLOSED")).toBe(false);
    for (const status of caseStatuses) expect(canTransitionCase("CLOSED", status)).toBe(false);
  });

  it("moves assessments PENDING/ASSESSED/FLAGGED -> UNDER_REVIEW -> outcome", () => {
    expect(canTransitionAssessment("FLAGGED", "UNDER_REVIEW")).toBe(true);
    expect(canTransitionAssessment("ASSESSED", "UNDER_REVIEW")).toBe(false);
    expect(canTransitionAssessment("UNDER_REVIEW", "RESOLVED")).toBe(true);
    expect(canTransitionAssessment("RESOLVED", "FLAGGED")).toBe(false);
  });

  it("assigns every rule type to at least one assessment type", () => {
    for (const type of ruleTypes) expect(ruleAppliesTo[type].length).toBeGreaterThan(0);
  });
});
