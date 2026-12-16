import type { BusinessRole } from "./roles";

export const businessPermissions = [
  "business:view",
  "business:manage",
  "staff:manage",
  "invoice:manage",
  "invoice:view",
  "payment:view",
  "settlement:request",
  "settlement:view",
  "report:view",
  "report:export",
  "settings:manage",
  "invoice:pay",
  "dispute:view",
  "dispute:manage",
  "refund:request",
  "refund:approve",
  "developer:manage",
] as const;

export type BusinessPermission = (typeof businessPermissions)[number];

const rolePermissions: Record<BusinessRole, readonly BusinessPermission[]> = {
  OWNER: businessPermissions,
  ADMINISTRATOR: [
    "business:view",
    "staff:manage",
    "invoice:manage",
    "invoice:view",
    "payment:view",
    "settlement:view",
    "report:view",
    "settings:manage",
    "dispute:view",
    "dispute:manage",
    "refund:request",
    "refund:approve",
    "developer:manage",
  ],
  FINANCE_OFFICER: [
    "business:view",
    "invoice:manage",
    "invoice:view",
    "payment:view",
    "settlement:view",
    "report:view",
    "report:export",
    "dispute:view",
    "dispute:manage",
    "refund:request",
  ],
  BUYER: ["business:view", "invoice:pay"],
};

export function permissionsForRole(role: BusinessRole): readonly BusinessPermission[] {
  return rolePermissions[role];
}

export function roleHasPermission(role: BusinessRole, permission: BusinessPermission): boolean {
  return rolePermissions[role].includes(permission);
}
