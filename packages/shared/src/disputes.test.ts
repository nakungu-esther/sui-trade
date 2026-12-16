import { describe, expect, it } from "vitest";
import { canTransitionDispute, canTransitionRefund, refundBalance } from "./disputes";
import { roleHasPermission } from "./permissions";

describe("refund balance", () => {
  it("counts completed refunds, reserves in-flight ones and releases finished failures", () => {
    const balance = refundBalance(BigInt(1000), [
      { status: "COMPLETED", amount: BigInt(300) },
      { status: "PROCESSING", amount: BigInt(200) },
      { status: "FAILED", amount: BigInt(400) },
      { status: "REJECTED", amount: BigInt(100) },
      { status: "CANCELLED", amount: BigInt(100) },
    ]);
    expect(balance).toEqual({ original: BigInt(1000), refunded: BigInt(300), reserved: BigInt(200), remaining: BigInt(500) });
  });

  it("never reports a negative remaining balance", () => {
    expect(refundBalance(BigInt(10), [{ status: "COMPLETED", amount: BigInt(15) }]).remaining).toBe(BigInt(0));
  });
});

describe("transitions", () => {
  it("only lets a decided dispute close, and a closed dispute never reopens", () => {
    expect(canTransitionDispute("OPEN", "CLOSED")).toBe(false);
    expect(canTransitionDispute("RESOLVED", "CLOSED")).toBe(true);
    expect(canTransitionDispute("CLOSED", "OPEN")).toBe(false);
    expect(canTransitionDispute("AWAITING_INFORMATION", "UNDER_REVIEW")).toBe(true);
  });

  it("keeps refunds on the approval path", () => {
    expect(canTransitionRefund("PENDING_APPROVAL", "PROCESSING")).toBe(false);
    expect(canTransitionRefund("APPROVED", "PROCESSING")).toBe(true);
    expect(canTransitionRefund("FAILED", "PROCESSING")).toBe(false);
    expect(canTransitionRefund("COMPLETED", "CANCELLED")).toBe(false);
  });
});

describe("dispute and refund permissions", () => {
  it("lets owners and administrators approve refunds, and finance officers only request them", () => {
    expect(roleHasPermission("OWNER", "refund:approve")).toBe(true);
    expect(roleHasPermission("ADMINISTRATOR", "refund:approve")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "refund:request")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "refund:approve")).toBe(false);
    expect(roleHasPermission("BUYER", "dispute:view")).toBe(false);
    expect(roleHasPermission("BUYER", "refund:request")).toBe(false);
  });
});
