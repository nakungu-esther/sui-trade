import { permissionsForRole, type BusinessRole, type PlatformRole } from "@suitrade/shared";
import { describe, expect, it } from "vitest";
import { navigationPermissions, type MembershipSummary } from "../features/businesses/active-business-state";
import { isActive, navigation, visibleNavigation } from "./navigation";

function labelsFor(platformRole: PlatformRole, roles: BusinessRole[] = []) {
  const permissions = new Set(roles.flatMap((role) => [...permissionsForRole(role)]));
  return visibleNavigation({ platformRole, permissions }).map((item) => item.label);
}

const BASE = ["Dashboard", "Businesses", "Exchange rates", "Notifications", "Settings"];
const PLANNED = ["Payments", "Settlements", "Transactions", "Reports"];
const ADMIN_ONLY = ["Reviews", "API monitoring"];

describe("permission-based navigation", () => {
  it("shows a signed-in user with no business only the account pages", () => {
    expect(labelsFor("USER")).toEqual(BASE);
  });

  it("shows an OWNER every business page", () => {
    expect(labelsFor("USER", ["OWNER"])).toEqual([
      "Dashboard",
      "Businesses",
      "Invoices",
      "Disputes",
      "Refunds",
      "Exchange rates",
      "Team",
      "Developers",
      "Notifications",
      "Settings",
    ]);
  });

  it("shows an ADMINISTRATOR the same business pages as an owner", () => {
    expect(labelsFor("USER", ["ADMINISTRATOR"])).toEqual(labelsFor("USER", ["OWNER"]));
  });

  it("shows a FINANCE_OFFICER finance pages but not the developer portal", () => {
    const labels = labelsFor("USER", ["FINANCE_OFFICER"]);
    expect(labels).toEqual(expect.arrayContaining(["Invoices", "Disputes", "Refunds", "Team"]));
    expect(labels).not.toContain("Developers");
  });

  it("shows a BUYER no invoice, payment, dispute or developer pages", () => {
    const labels = labelsFor("USER", ["BUYER"]);
    for (const hidden of ["Invoices", "Refunds", "Disputes", "Developers"]) expect(labels).not.toContain(hidden);
  });

  it("shows a RISK_REVIEWER the risk workspace but not admin-only pages", () => {
    const labels = labelsFor("RISK_REVIEWER");
    expect(labels).toContain("Risk review");
    for (const hidden of ADMIN_ONLY) expect(labels).not.toContain(hidden);
    expect(labels).not.toContain("Invoices");
  });

  it("shows a PLATFORM_ADMIN the admin pages, and business pages only through a membership", () => {
    const labels = labelsFor("PLATFORM_ADMIN");
    expect(labels).toEqual([...BASE, ...ADMIN_ONLY, "Risk review"]);
    expect(labelsFor("PLATFORM_ADMIN", ["OWNER"])).toContain("Invoices");
  });

  it("never shows planned placeholder pages, whatever the role", () => {
    const everyone: Array<[PlatformRole, BusinessRole[]]> = [
      ["USER", ["OWNER"]],
      ["USER", ["FINANCE_OFFICER"]],
      ["RISK_REVIEWER", ["ADMINISTRATOR"]],
      ["PLATFORM_ADMIN", ["OWNER"]],
    ];
    for (const [platformRole, roles] of everyone) {
      for (const planned of PLANNED) expect(labelsFor(platformRole, roles)).not.toContain(planned);
    }
  });

  it("keeps planned pages in the configuration with a declared permission", () => {
    const planned = navigation.filter((item) => item.status === "planned");
    expect(planned.map((item) => item.label).sort()).toEqual([...PLANNED].sort());
    expect(planned.every((item) => item.requires.kind === "business-permission")).toBe(true);
  });

  it("declares a requirement for every item and uses each path once", () => {
    const hrefs = navigation.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(navigation.every((item) => Boolean(item.requires))).toBe(true);
  });

  it("marks only the matching item active", () => {
    const byLabel = (label: string) => navigation.find((item) => item.label === label)!;
    expect(isActive(byLabel("Dashboard"), "/dashboard/developers")).toBe(false);
    expect(isActive(byLabel("Developers"), "/dashboard/developers")).toBe(true);
    expect(isActive(byLabel("Risk review"), "/risk/cases/1")).toBe(true);
    expect(isActive(byLabel("Risk review"), "/riskier")).toBe(false);
  });
});

describe("navigation follows the selected business", () => {
  const memberships: MembershipSummary[] = [
    { id: "a", businessName: "Nakato Exports", viewerRole: "OWNER" },
    { id: "b", businessName: "Kampala Coffee", viewerRole: "BUYER" },
    { id: "c", businessName: "Lake Traders", viewerRole: "FINANCE_OFFICER" },
  ];
  const labels = (active: string | null) =>
    visibleNavigation({ platformRole: "USER", permissions: navigationPermissions(active, memberships) }).map((item) => item.label);

  it("uses only the selected membership", () => {
    expect(labels("b")).not.toContain("Invoices");
    expect(labels("c")).toContain("Invoices");
    expect(labels("c")).not.toContain("Developers");
    expect(labels("a")).toContain("Developers");
  });

  it("combines memberships when all businesses are shown", () => {
    expect(labels(null)).toContain("Developers");
    expect(labels(null)).toContain("Invoices");
  });

  it("grants nothing for a business the user is not a member of", () => {
    expect(labels("someone-else")).toEqual(BASE);
  });
});
