"use client";

import type { DailyCount, DashboardSummary } from "@suitrade/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect } from "react";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveBusiness } from "@/features/businesses/active-business";
import { dashboardSummaryPath } from "@/features/businesses/active-business-state";

export function DashboardView() {
  const { activeBusinessId, activeBusiness, businesses, select } = useActiveBusiness();
  const queryClient = useQueryClient();
  const summary = useQuery({
    queryKey: ["dashboard", activeBusinessId ?? "all"],
    queryFn: () => api<DashboardSummary>(dashboardSummaryPath(activeBusinessId)),
  });

  // The API refused the selected business (for example, the membership was removed): forget the
  // choice and reload the membership list, so the selector only offers businesses the user still has.
  const refused = summary.error instanceof ApiError && summary.error.status === 403 && activeBusinessId !== null;
  useEffect(() => {
    if (!refused) return;
    select(null);
    void queryClient.invalidateQueries({ queryKey: ["businesses"] });
  }, [refused, select, queryClient]);

  if (summary.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-56" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-28" />
          ))}
        </div>
        <Skeleton className="h-56" />
      </div>
    );
  }

  if (summary.isError || !summary.data) {
    const message = summary.error instanceof ApiError ? summary.error.message : "The dashboard could not be loaded";
    return (
      <Card className="p-6">
        <h1 className="font-serif text-3xl">Dashboard unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <Button className="mt-4" onClick={() => void summary.refetch()}>
          Try again
        </Button>
      </Card>
    );
  }

  const data = summary.data;
  const { access } = data;
  // Figures the role may not see are left out, not shown as zero.
  const figures = [
    ["Total invoices", data.totalInvoices, access.invoices],
    ["Confirmed payments", data.confirmedPayments, access.payments],
    ["Pending payments", data.pendingPayments, access.payments],
    ["Completed settlements", data.completedSettlements, access.settlements],
    ["Failed payments", data.failedTransactions, access.payments],
    ["Unread notices", data.unreadNotifications, true],
  ] as const;
  const visibleFigures = figures.filter(([, , visible]) => visible);
  const noFinancialAccess = !access.invoices && !access.payments && !access.settlements;
  const eyebrow =
    data.scope === "platform"
      ? "Platform view"
      : data.scope === "business"
        ? (activeBusiness?.businessName ?? "Selected business")
        : "Your businesses";

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">
          {eyebrow}
        </p>
        <h1 className="mt-2 font-serif text-4xl">Dashboard</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
          {data.scope === "business"
            ? "Counts come from the selected business. A new business stays at zero until invoices and verified payments exist."
            : "Counts come from your account. A new account stays at zero until invoices and verified payments exist."}
        </p>
      </div>
      {noFinancialAccess ? <NoFiguresNotice hasBusinesses={businesses.length > 0} /> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {visibleFigures.map(([label, value]) => (
          <Card key={label} className="p-5">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="mt-3 font-serif text-4xl tabular-nums">{value}</p>
          </Card>
        ))}
      </div>
      {access.payments || access.settlements ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {access.payments ? <ActivityChart title="Confirmed payments" series={data.paymentActivity} /> : null}
          {access.settlements ? <ActivityChart title="Completed settlements" series={data.settlementActivity} /> : null}
        </div>
      ) : null}
      {access.payments ? (
        <Card className="overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-serif text-2xl">Recent transactions</h2>
          </div>
          {data.recentTransactions.length === 0 ? (
            <p className="px-5 py-10 text-sm text-muted-foreground">No transactions have been recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="px-5 py-3 font-medium">Reference</th>
                    <th className="px-5 py-3 font-medium">Invoice</th>
                    <th className="px-5 py-3 font-medium">Amount</th>
                    <th className="px-5 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium">When</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentTransactions.map((transaction) => (
                    <tr key={transaction.id} className="border-t border-border">
                      <td className="px-5 py-3">{transaction.reference}</td>
                      <td className="px-5 py-3">{transaction.invoiceNumber ?? "None"}</td>
                      <td className="px-5 py-3 tabular-nums">{transaction.amount ?? "None"}</td>
                      <td className="px-5 py-3">{transaction.status}</td>
                      <td className="px-5 py-3">{new Date(transaction.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}

function NoFiguresNotice({ hasBusinesses }: { hasBusinesses: boolean }) {
  return (
    <Card className="p-6">
      <h2 className="font-serif text-2xl">{hasBusinesses ? "No financial figures for your role" : "No business yet"}</h2>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
        {hasBusinesses
          ? "Your role in this business does not include invoices, payments or settlements. Ask an owner or administrator if you need access."
          : "Invoices, payments and settlements appear here once you create a business or accept an invitation to one."}
      </p>
      {hasBusinesses ? null : (
        <Button asChild className="mt-4">
          <Link href="/businesses/new">Create a business</Link>
        </Button>
      )}
    </Card>
  );
}

function ActivityChart({ title, series }: { title: string; series: DailyCount[] }) {
  const peak = Math.max(1, ...series.map((item) => item.count));
  const total = series.reduce((sum, item) => sum + item.count, 0);
  return (
    <Card className="p-5">
      <h2 className="font-serif text-2xl">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {total === 0 ? "No activity in the last 14 days." : `${total} in the last 14 days.`}
      </p>
      <div className="mt-6 flex h-28 items-end gap-1">
        {series.map((item) => (
          <div key={item.date} className="flex h-full flex-1 items-end" title={`${item.date}: ${item.count}`}>
            <div
              className={item.count === 0 ? "w-full rounded-sm bg-border" : "w-full rounded-sm bg-primary"}
              style={{ height: item.count === 0 ? "2px" : `${(item.count / peak) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <ul className="sr-only">
        {series.map((item) => (
          <li key={item.date}>
            {item.date}: {item.count}
          </li>
        ))}
      </ul>
    </Card>
  );
}
