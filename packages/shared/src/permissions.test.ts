import { describe, expect, it } from "vitest";
import { roleHasPermission } from "./permissions";

describe("business role permissions", () => {
  it("lets the owner manage the business, request settlement, and export reports", () => {
    expect(roleHasPermission("OWNER", "business:manage")).toBe(true);
    expect(roleHasPermission("OWNER", "settlement:request")).toBe(true);
    expect(roleHasPermission("OWNER", "report:export")).toBe(true);
    expect(roleHasPermission("OWNER", "staff:manage")).toBe(true);
  });

  it("lets an administrator manage staff and invoices without requesting payout", () => {
    expect(roleHasPermission("ADMINISTRATOR", "staff:manage")).toBe(true);
    expect(roleHasPermission("ADMINISTRATOR", "invoice:manage")).toBe(true);
    expect(roleHasPermission("ADMINISTRATOR", "settings:manage")).toBe(true);
    expect(roleHasPermission("ADMINISTRATOR", "settlement:request")).toBe(false);
    expect(roleHasPermission("ADMINISTRATOR", "business:manage")).toBe(false);
    expect(roleHasPermission("ADMINISTRATOR", "report:export")).toBe(false);
  });

  it("lets a finance officer manage invoices, view activity, and export reports, but not staff or payouts", () => {
    expect(roleHasPermission("FINANCE_OFFICER", "invoice:view")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "payment:view")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "settlement:view")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "report:export")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "invoice:manage")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "staff:manage")).toBe(false);
    expect(roleHasPermission("FINANCE_OFFICER", "settlement:request")).toBe(false);
  });

  it("lets a buyer view the business and pay an invoice", () => {
    expect(roleHasPermission("BUYER", "business:view")).toBe(true);
    expect(roleHasPermission("BUYER", "invoice:pay")).toBe(true);
    expect(roleHasPermission("BUYER", "invoice:view")).toBe(false);
    expect(roleHasPermission("BUYER", "payment:view")).toBe(false);
    expect(roleHasPermission("BUYER", "staff:manage")).toBe(false);
  });

  it("lets every member view the business and keeps settings with owners and administrators", () => {
    expect(roleHasPermission("FINANCE_OFFICER", "business:view")).toBe(true);
    expect(roleHasPermission("FINANCE_OFFICER", "settings:manage")).toBe(false);
    expect(roleHasPermission("ADMINISTRATOR", "business:view")).toBe(true);
    expect(roleHasPermission("OWNER", "business:view")).toBe(true);
  });
});
