"use client";

import type { AuthSession } from "@suitrade/types";
import { platformRoleLabels } from "@suitrade/shared";
import { useQuery } from "@tanstack/react-query";
import { Bell, ChevronRight, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export function SettingsView() {
  const session = useQuery({
    queryKey: ["me"],
    queryFn: () => api<AuthSession>("/api/auth/me"),
  });

  if (session.isLoading) return <Skeleton className="h-48" />;
  if (!session.data) return null;
  const user = session.data.user;

  return (
    <div className="mx-auto max-w-3xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Account</p>
      <h1 className="mt-2 font-serif text-4xl">Settings</h1>
      <Card className="mt-6 divide-y divide-border">
        <Setting label="Name" value={user.fullName} />
        <Setting label="Email" value={user.email} />
        <div className="flex items-center justify-between gap-4 px-5 py-4">
          <div>
            <p className="text-sm text-muted-foreground">Platform role</p>
            <p className="mt-1 text-sm">{platformRoleLabels[user.platformRole]}</p>
          </div>
          <Badge>{user.platformRole}</Badge>
        </div>
        <Setting label="Member since" value={new Date(user.createdAt).toLocaleDateString()} />
      </Card>
      <Card className="mt-4">
        <Link href="/settings/notifications" className="flex items-center gap-3 px-5 py-4 hover:bg-muted">
          <Bell className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="flex-1">
            <span className="block text-sm font-medium">Notification preferences</span>
            <span className="block text-sm text-muted-foreground">Email, in-app alerts, alert types, and time zone</span>
          </span>
          <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
        <Link href="/settings/security" className="flex items-center gap-3 border-t px-5 py-4 hover:bg-muted">
          <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className="flex-1">
            <span className="block text-sm font-medium">Security and privacy</span>
            <span className="block text-sm text-muted-foreground">Password, sessions, data export, and account deactivation</span>
          </span>
          <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Link>
      </Card>
      <p className="mt-4 text-sm text-muted-foreground">
        Open Businesses to register a company, invite the team, or link a public Sui address.
      </p>
    </div>
  );
}

function Setting({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-5 py-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm">{value}</p>
    </div>
  );
}
