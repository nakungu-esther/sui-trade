import type { BusinessPermission, PlatformRole } from "@suitrade/shared";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  Building2,
  Code2,
  Coins,
  FileText,
  Landmark,
  LayoutDashboard,
  MessageSquareWarning,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Undo2,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/**
 * Who may see a menu item. This only decides what the menu shows: every page's data comes from
 * the API, which checks the same permissions again on every request.
 */
export type NavigationRequirement =
  | { kind: "signed-in" }
  | { kind: "business-permission"; permission: BusinessPermission }
  | { kind: "platform-role"; roles: readonly PlatformRole[] };

export type NavigationItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  requires: NavigationRequirement;
  /** "prefix" also marks the item active on pages below it. */
  match: "exact" | "prefix";
  /** Planned pages exist as routes but stay out of the menu until the feature is built. */
  status: "ready" | "planned";
};

export type NavigationContext = {
  platformRole: PlatformRole;
  /** Business permissions for the selected business, or for all memberships when none is selected. */
  permissions: ReadonlySet<BusinessPermission>;
};

const signedIn: NavigationRequirement = { kind: "signed-in" };
const permission = (value: BusinessPermission): NavigationRequirement => ({ kind: "business-permission", permission: value });
const platformRoles = (...roles: PlatformRole[]): NavigationRequirement => ({ kind: "platform-role", roles });

/** The single source of truth for the main menu. */
export const navigation: readonly NavigationItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, requires: signedIn, match: "exact", status: "ready" },
  { href: "/businesses", label: "Businesses", icon: Building2, requires: signedIn, match: "exact", status: "ready" },
  { href: "/invoices", label: "Invoices", icon: FileText, requires: permission("invoice:view"), match: "exact", status: "ready" },
  { href: "/payments", label: "Payments", icon: Wallet, requires: permission("payment:view"), match: "exact", status: "planned" },
  { href: "/settlements", label: "Settlements", icon: Landmark, requires: permission("settlement:view"), match: "exact", status: "planned" },
  { href: "/disputes", label: "Disputes", icon: MessageSquareWarning, requires: permission("dispute:view"), match: "exact", status: "ready" },
  // The refund list is built from verified payments, so it needs payment:view.
  { href: "/refunds", label: "Refunds", icon: Undo2, requires: permission("payment:view"), match: "exact", status: "ready" },
  { href: "/exchange-rates", label: "Exchange rates", icon: Coins, requires: signedIn, match: "exact", status: "ready" },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRight, requires: permission("payment:view"), match: "exact", status: "planned" },
  { href: "/reports", label: "Reports", icon: BarChart3, requires: permission("report:view"), match: "exact", status: "planned" },
  { href: "/team", label: "Team", icon: Users, requires: permission("business:view"), match: "exact", status: "ready" },
  { href: "/dashboard/developers", label: "Developers", icon: Code2, requires: permission("developer:manage"), match: "exact", status: "ready" },
  { href: "/notifications", label: "Notifications", icon: Bell, requires: signedIn, match: "exact", status: "ready" },
  { href: "/settings", label: "Settings", icon: Settings, requires: signedIn, match: "exact", status: "ready" },
  { href: "/reviews", label: "Reviews", icon: ShieldCheck, requires: platformRoles("PLATFORM_ADMIN"), match: "exact", status: "ready" },
  {
    href: "/dashboard/developers/monitoring",
    label: "API monitoring",
    icon: Activity,
    requires: platformRoles("PLATFORM_ADMIN"),
    match: "exact",
    status: "ready",
  },
  {
    href: "/risk",
    label: "Risk review",
    icon: ShieldAlert,
    requires: platformRoles("RISK_REVIEWER", "PLATFORM_ADMIN"),
    match: "prefix",
    status: "ready",
  },
];

export function meetsRequirement(requirement: NavigationRequirement, context: NavigationContext): boolean {
  switch (requirement.kind) {
    case "signed-in":
      return true;
    case "business-permission":
      return context.permissions.has(requirement.permission);
    case "platform-role":
      return requirement.roles.includes(context.platformRole);
  }
}

export function visibleNavigation(context: NavigationContext, items: readonly NavigationItem[] = navigation): NavigationItem[] {
  return items.filter((item) => item.status === "ready" && meetsRequirement(item.requires, context));
}

export function isActive(item: NavigationItem, pathname: string): boolean {
  if (item.match === "prefix") return pathname === item.href || pathname.startsWith(`${item.href}/`);
  return pathname === item.href;
}
