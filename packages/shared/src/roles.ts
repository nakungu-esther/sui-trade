export const platformRoles = ["USER", "RISK_REVIEWER", "PLATFORM_ADMIN"] as const;
export type PlatformRole = (typeof platformRoles)[number];

export const businessRoles = ["OWNER", "ADMINISTRATOR", "FINANCE_OFFICER", "BUYER"] as const;
export type BusinessRole = (typeof businessRoles)[number];

export const businessRoleLabels: Record<BusinessRole, string> = {
  OWNER: "Business owner",
  ADMINISTRATOR: "Administrator",
  FINANCE_OFFICER: "Finance officer",
  BUYER: "Buyer",
};

export const platformRoleLabels: Record<PlatformRole, string> = {
  USER: "Member",
  RISK_REVIEWER: "Risk reviewer",
  PLATFORM_ADMIN: "Platform administrator",
};

/** Platform roles that may see risk alerts, cases and screening results. Merchants never can. */
export const riskReviewRoles: readonly PlatformRole[] = ["RISK_REVIEWER", "PLATFORM_ADMIN"];
