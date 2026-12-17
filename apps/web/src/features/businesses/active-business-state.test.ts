import { describe, expect, it } from "vitest";
import {
  activeBusinessStorageKey,
  dashboardSummaryPath,
  navigationPermissions,
  resolveActiveBusiness,
  type MembershipSummary,
} from "./active-business-state";

const one: MembershipSummary[] = [{ id: "a", businessName: "Nakato Exports", viewerRole: "OWNER" }];
const two: MembershipSummary[] = [
  ...one,
  { id: "b", businessName: "Kampala Coffee", viewerRole: "BUYER" },
];

describe("resolveActiveBusiness", () => {
  it("selects the only business of a single-business user", () => {
    expect(resolveActiveBusiness(null, one)).toBe("a");
  });

  it("starts a multi-business user on all businesses", () => {
    expect(resolveActiveBusiness(null, two)).toBeNull();
  });

  it("keeps a remembered choice while the user is still a member", () => {
    expect(resolveActiveBusiness("b", two)).toBe("b");
  });

  it("drops a remembered business the user no longer belongs to", () => {
    expect(resolveActiveBusiness("gone", two)).toBeNull();
    expect(resolveActiveBusiness("gone", one)).toBe("a");
  });

  it("selects nothing for a user without businesses", () => {
    expect(resolveActiveBusiness(null, [])).toBeNull();
    expect(resolveActiveBusiness("a", [])).toBeNull();
  });
});

describe("navigationPermissions", () => {
  it("returns only the selected membership's permissions", () => {
    const buyer = navigationPermissions("b", two);
    expect([...buyer]).toEqual(["business:view", "invoice:pay"]);
  });

  it("returns the union of memberships on all businesses", () => {
    const all = navigationPermissions(null, two);
    expect(all.has("developer:manage")).toBe(true);
    expect(all.has("invoice:pay")).toBe(true);
  });

  it("returns nothing without memberships", () => {
    expect(navigationPermissions(null, []).size).toBe(0);
  });
});

describe("dashboard requests", () => {
  it("asks for the selected business, or for all businesses", () => {
    expect(dashboardSummaryPath(null)).toBe("/api/dashboard/summary");
    expect(dashboardSummaryPath("6f1c2b8e-0000-4000-8000-000000000000")).toBe(
      "/api/dashboard/summary?businessId=6f1c2b8e-0000-4000-8000-000000000000",
    );
  });

  it("encodes the id rather than trusting it", () => {
    expect(dashboardSummaryPath("a&businessId=b")).toBe("/api/dashboard/summary?businessId=a%26businessId%3Db");
  });

  it("remembers the choice per user", () => {
    expect(activeBusinessStorageKey("u1")).not.toBe(activeBusinessStorageKey("u2"));
  });
});
