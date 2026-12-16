import { describe, expect, it } from "vitest";
import {
  canTransitionVerification,
  merchantEditableStatuses,
  requiredDocumentsFor,
  verificationTransitions,
} from "./onboarding";
import { businessVerificationStatuses } from "./statuses";

describe("verification state machine", () => {
  it("defines exits for every status", () => {
    for (const status of businessVerificationStatuses) expect(verificationTransitions[status]).toBeDefined();
  });

  it("never leaves APPROVED", () => {
    for (const status of businessVerificationStatuses) expect(canTransitionVerification("APPROVED", status)).toBe(false);
  });

  it("follows the review path and allows resubmission after a request for information", () => {
    expect(canTransitionVerification("NOT_STARTED", "IN_PROGRESS")).toBe(true);
    expect(canTransitionVerification("IN_PROGRESS", "SUBMITTED")).toBe(true);
    expect(canTransitionVerification("SUBMITTED", "UNDER_REVIEW")).toBe(true);
    expect(canTransitionVerification("UNDER_REVIEW", "REQUIRES_MORE_INFORMATION")).toBe(true);
    expect(canTransitionVerification("REQUIRES_MORE_INFORMATION", "SUBMITTED")).toBe(true);
    expect(canTransitionVerification("IN_PROGRESS", "APPROVED")).toBe(false);
    expect(canTransitionVerification("REQUIRES_MORE_INFORMATION", "APPROVED")).toBe(false);
  });

  it("does not let the merchant edit while a review is open or after approval", () => {
    expect(merchantEditableStatuses).not.toContain("SUBMITTED");
    expect(merchantEditableStatuses).not.toContain("UNDER_REVIEW");
    expect(merchantEditableStatuses).not.toContain("APPROVED");
  });

  it("falls back to the platform default for countries without an entry", () => {
    expect(requiredDocumentsFor("ug")).toContain("REGISTRATION_CERTIFICATE");
    expect(requiredDocumentsFor("ZZ").length).toBeGreaterThan(0);
  });
});
