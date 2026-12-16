"use client";

import type { AuthSession } from "@suitrade/types";
import { platformRoleLabels } from "@suitrade/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  Building2,
  FileText,
  Code2,
  Coins,
  Activity,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  ShieldCheck,
  MessageSquareWarning,
  Undo2,
  Users,
  Wallet,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { NotificationBell } from "@/features/notifications/notification-bell";

const navigation = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/businesses", label: "Businesses", icon: Building2 },
  { href: "/invoices", label: "Invoices", icon: FileText },
  { href: "/payments", label: "Payments", icon: Wallet },
  { href: "/settlements", label: "Settlements", icon: Landmark },
  { href: "/disputes", label: "Disputes", icon: MessageSquareWarning },
  { href: "/refunds", label: "Refunds", icon: Undo2 },
  { href: "/exchange-rates", label: "Exchange rates", icon: Coins },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { href: "/reports", label: "Reports", icon: BarChart3 },
  { href: "/team", label: "Team", icon: Users },
  { href: "/dashboard/developers", label: "Developers", icon: Code2 },
  { href: "/notifications", label: "Notifications", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const session = useQuery({
    queryKey: ["me"],
    queryFn: () => api<AuthSession>("/api/auth/me"),
  });

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (session.isError) router.replace("/login");
  }, [router, session.isError]);

  async function logout() {
    setLoggingOut(true);
    try {
      await api("/api/auth/logout", { method: "POST" });
      queryClient.clear();
      toast.success("You have logged out");
      router.replace("/login");
    } catch {
      toast.error("Logout could not be completed. Refresh the page and try again.");
      setLoggingOut(false);
    }
  }

  if (session.isLoading) {
    return (
      <div className="min-h-screen bg-background p-6">
        <div className="mx-auto grid max-w-6xl gap-4 md:grid-cols-[16rem_1fr]">
          <Skeleton className="h-80" />
          <Skeleton className="h-80" />
        </div>
      </div>
    );
  }

  if (!session.data) return null;
  const user = session.data.user;

  const links = (
    <ul className="space-y-1">
      {navigation.map((item) => {
        const active = pathname === item.href;
        const Icon = item.icon;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm",
                active ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {item.label}
            </Link>
          </li>
        );
      })}
      {user.platformRole === "PLATFORM_ADMIN" ? (
        <li>
          <Link
            href="/reviews"
            aria-current={pathname === "/reviews" ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm",
              pathname === "/reviews" ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted",
            )}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Reviews
          </Link>
        </li>
      ) : null}
      {user.platformRole === "PLATFORM_ADMIN" ? (
        <li>
          <Link
            href="/dashboard/developers/monitoring"
            aria-current={pathname === "/dashboard/developers/monitoring" ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm",
              pathname === "/dashboard/developers/monitoring" ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted",
            )}
          >
            <Activity className="h-4 w-4" aria-hidden="true" />
            API monitoring
          </Link>
        </li>
      ) : null}
      {user.platformRole === "RISK_REVIEWER" || user.platformRole === "PLATFORM_ADMIN" ? (
        <li>
          <Link
            href="/risk"
            aria-current={pathname.startsWith("/risk") ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm",
              pathname.startsWith("/risk") ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted",
            )}
          >
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Risk review
          </Link>
        </li>
      ) : null}
    </ul>
  );

  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between border-b border-border bg-card px-4 py-3 lg:hidden">
        <Link href="/dashboard" className="font-serif text-xl">
          SuiTrade
        </Link>
        <div className="flex items-center gap-2">
          <NotificationBell />
          <Button variant="outline" size="sm" aria-expanded={menuOpen} aria-controls="mobile-nav" onClick={() => setMenuOpen((open) => !open)}>
            {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            <span className="sr-only">Menu</span>
          </Button>
        </div>
      </header>
      {menuOpen ? (
        <nav id="mobile-nav" aria-label="Primary" className="border-b border-border bg-card p-4 lg:hidden">
          {links}
        </nav>
      ) : null}
      <div className="mx-auto grid max-w-7xl lg:grid-cols-[16.5rem_1fr]">
        <aside className="sticky top-0 hidden h-screen flex-col border-r border-border bg-card px-4 py-6 lg:flex">
          <Link href="/dashboard" className="px-3">
            <span className="font-serif text-2xl">SuiTrade</span>
            <span className="mt-1 block text-xs uppercase tracking-[0.16em] text-accent">Africa</span>
          </Link>
          <nav aria-label="Primary" className="mt-8 flex-1">
            {links}
          </nav>
          <div className="border-t border-border px-3 pt-4">
            <p className="truncate text-sm font-medium">{user.fullName}</p>
            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
            <p className="mt-1 text-xs text-muted-foreground">{platformRoleLabels[user.platformRole]}</p>
          </div>
        </aside>
        <div className="min-w-0">
          <div className="flex items-center justify-end gap-2 border-b border-border bg-card/80 px-4 py-3 sm:px-8">
            <NotificationBell className="hidden lg:block" />
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm">
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  Log out
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogTitle>Log out of SuiTrade?</DialogTitle>
                <DialogDescription>
                  This ends the session on this browser. You will need to sign in again to view account activity.
                </DialogDescription>
                <div className="mt-6 flex justify-end gap-2">
                  <DialogClose asChild>
                    <Button variant="outline">Stay signed in</Button>
                  </DialogClose>
                  <Button onClick={() => void logout()} disabled={loggingOut}>
                    {loggingOut ? "Logging out" : "Log out"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <main className="px-4 py-8 sm:px-8">{children}</main>
        </div>
      </div>
    </div>
  );
}
