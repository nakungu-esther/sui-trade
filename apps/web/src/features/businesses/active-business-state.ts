import { businessPermissions, permissionsForRole, type BusinessPermission, type BusinessRole } from "@suitrade/shared";

/** The parts of a membership the selector needs. The list comes from `/api/businesses/me`. */
export type MembershipSummary = { id: string; businessName: string; viewerRole: BusinessRole };

/**
 * The business to show. A remembered choice is kept only while the user is still a member;
 * a user with exactly one business gets that business; anyone else starts on "all businesses" (null).
 * The API checks membership again on every request, so this is a convenience, not a control.
 */
export function resolveActiveBusiness(stored: string | null, memberships: readonly MembershipSummary[]): string | null {
  if (stored && memberships.some((membership) => membership.id === stored)) return stored;
  const only = memberships.length === 1 ? memberships[0] : undefined;
  return only ? only.id : null;
}

/**
 * Permissions that decide which menu items show. With a business selected, only that membership
 * counts; on "all businesses", any membership that grants a permission counts.
 */
export function navigationPermissions(
  activeBusinessId: string | null,
  memberships: readonly MembershipSummary[],
): ReadonlySet<BusinessPermission> {
  const relevant = activeBusinessId ? memberships.filter((membership) => membership.id === activeBusinessId) : memberships;
  const granted = new Set<BusinessPermission>();
  for (const membership of relevant) {
    for (const permission of permissionsForRole(membership.viewerRole)) granted.add(permission);
  }
  // Keep a stable order for anyone who lists them.
  return new Set(businessPermissions.filter((permission) => granted.has(permission)));
}

export function dashboardSummaryPath(activeBusinessId: string | null): string {
  return activeBusinessId
    ? `/api/dashboard/summary?businessId=${encodeURIComponent(activeBusinessId)}`
    : "/api/dashboard/summary";
}

export function activeBusinessStorageKey(userId: string): string {
  return `suitrade.activeBusiness.${userId}`;
}
