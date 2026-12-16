"use client";

import { notificationCategories, notificationCategoryLabels, type NotificationCategory } from "@suitrade/shared";
import type { NotificationItem } from "@suitrade/types";
import { Bell, Settings2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PageError } from "@/features/businesses/states";
import { useMarkAllRead, useMarkRead, useNotifications, useTimeZone } from "./hooks";
import { NotificationRow } from "./notification-row";

const PAGE_SIZE = 20;
type ReadFilter = "all" | "unread" | "read";

const selectClass =
  "h-10 rounded-md border border-border bg-card px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function NotificationCenter() {
  const [category, setCategory] = useState<NotificationCategory | "">("");
  const [readFilter, setReadFilter] = useState<ReadFilter>("all");
  const [page, setPage] = useState(1);
  const timeZone = useTimeZone();
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const list = useNotifications({
    page,
    limit: PAGE_SIZE,
    ...(category ? { category } : {}),
    ...(readFilter === "all" ? {} : { read: readFilter === "read" }),
  });
  const totalPages = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE_SIZE));
  const unreadCount = list.data?.unreadCount ?? 0;

  function openItem(item: NotificationItem) {
    if (!item.read) markRead.mutate(item.id);
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Alerts</p>
          <h1 className="mt-2 font-serif text-4xl">Notifications</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {unreadCount === 1 ? "1 unread notification" : `${unreadCount} unread notifications`}. Times shown in {timeZone}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={unreadCount === 0 || markAll.isPending}
            onClick={() =>
              markAll.mutate(category ? { category } : {}, {
                onSuccess: (data) => toast.success(data.updated === 1 ? "1 notification marked read" : `${data.updated} notifications marked read`),
                onError: () => toast.error("Notifications could not be marked as read. Try again."),
              })
            }
          >
            {category ? `Mark ${notificationCategoryLabels[category].toLowerCase()} read` : "Mark all read"}
          </Button>
          <Button variant="ghost" asChild>
            <Link href="/settings/notifications">
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              Preferences
            </Link>
          </Button>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <label className="sr-only" htmlFor="notification-category">
          Type
        </label>
        <select
          id="notification-category"
          className={selectClass}
          value={category}
          onChange={(event) => {
            setPage(1);
            setCategory(event.target.value as NotificationCategory | "");
          }}
        >
          <option value="">All types</option>
          {notificationCategories.map((value) => (
            <option key={value} value={value}>
              {notificationCategoryLabels[value]}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="notification-read">
          Read status
        </label>
        <select
          id="notification-read"
          className={selectClass}
          value={readFilter}
          onChange={(event) => {
            setPage(1);
            setReadFilter(event.target.value as ReadFilter);
          }}
        >
          <option value="all">Read and unread</option>
          <option value="unread">Unread only</option>
          <option value="read">Read only</option>
        </select>
      </div>

      <Card className="mt-4 overflow-hidden">
        {list.isLoading ? (
          <div className="space-y-3 p-4" aria-busy="true">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-14" />
            ))}
          </div>
        ) : list.isError ? (
          <div className="p-4">
            <PageError message="Notifications could not be loaded. Refresh the page and try again." />
          </div>
        ) : list.data && list.data.notifications.length > 0 ? (
          <ul className="divide-y divide-border">
            {list.data.notifications.map((item) => (
              <li key={item.id}>
                <NotificationRow item={item} timeZone={timeZone} onOpen={openItem} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="px-6 py-14 text-center">
            <Bell className="mx-auto h-7 w-7 text-muted-foreground" aria-hidden="true" />
            <p className="mt-3 font-medium">No notifications here</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {category || readFilter !== "all"
                ? "Nothing matches these filters."
                : "Invoice, payment, settlement, reconciliation, and security alerts will appear here."}
            </p>
          </div>
        )}
      </Card>

      {totalPages > 1 ? (
        <nav aria-label="Notification pages" className="mt-4 flex items-center justify-between gap-3">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
            Previous
          </Button>
          <p className="text-sm text-muted-foreground">
            Page {page} of {totalPages}
          </p>
          <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>
            Next
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
