"use client";

import type { AuthSession } from "@suitrade/types";
import { platformRoleLabels } from "@suitrade/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { isActive, visibleNavigation } from "@/lib/navigation";
import { landingPathFor, loginHref } from "@/lib/redirects";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ActiveBusinessProvider, BusinessSelector, useActiveBusiness } from "@/features/businesses/active-business";
import { NotificationBell } from "@/features/notifications/notification-bell";

function ShellSkeleton() {
  return (
    <div className="min-h-screen bg-background p-6">
      <div className="mx-auto grid max-w-6xl gap-4 md:grid-cols-[16rem_1fr]">
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const session = useQuery({
    queryKey: ["me"],
    queryFn: () => api<AuthSession>("/api/auth/me"),
  });

  useEffect(() => {
    // Come back to this page after signing in. loginHref drops anything that is not a safe local path.
    if (session.isError) router.replace(loginHref(`${window.location.pathname}${window.location.search}`));
  }, [router, session.isError]);

  if (session.isLoading) return <ShellSkeleton />;
  if (!session.data) return null;

  return (
    <ActiveBusinessProvider userId={session.data.user.id}>
      <ShellFrame user={session.data.user}>{children}</ShellFrame>
    </ActiveBusinessProvider>
  );
}

function ShellFrame({ user, children }: { user: AuthSession["user"]; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const { ready, permissions } = useActiveBusiness();

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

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

  if (!ready) return <ShellSkeleton />;

  const items = visibleNavigation({ platformRole: user.platformRole, permissions });
  // The logo goes to the workspace this role lands on after signing in.
  const workspaceHref = landingPathFor(user.platformRole);
  const links = (
    <ul className="space-y-1">
      {items.map((item) => {
        const active = isActive(item, pathname);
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
    </ul>
  );

  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between border-b border-border bg-card px-4 py-3 lg:hidden">
        <Link href={workspaceHref} className="font-serif text-xl">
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
          <Link href={workspaceHref} className="px-3">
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
          <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border bg-card/80 px-4 py-3 sm:px-8">
            <BusinessSelector className="mr-auto" />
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
