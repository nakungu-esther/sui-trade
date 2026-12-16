"use client";

import type { NotificationItem } from "@suitrade/types";
import { Bell, Settings2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useMarkAllRead, useMarkRead, useNotifications, useTimeZone, useUnreadCount } from "./hooks";
import { NotificationRow } from "./notification-row";

export function NotificationBell({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const unread = useUnreadCount();
  const recent = useNotifications({ limit: 8 }, open);
  const timeZone = useTimeZone();
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const count = unread.data?.unreadCount ?? 0;

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function openItem(item: NotificationItem) {
    if (!item.read) markRead.mutate(item.id);
    if (item.link) setOpen(false);
  }

  function readAll() {
    markAll.mutate(
      {},
      {
        onError: () => toast.error("Notifications could not be marked as read. Try again."),
      },
    );
  }

  const badge = count > 99 ? "99+" : String(count);

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <Button
        variant="outline"
        size="sm"
        className="relative"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {count > 0 ? (
          <span className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-accent px-1 text-center text-[11px] font-semibold leading-5 text-accent-foreground">
            {badge}
          </span>
        ) : null}
      </Button>
      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label="Recent notifications"
          className="absolute right-0 z-50 mt-2 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-card shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <p className="text-sm font-semibold">Notifications</p>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" disabled={count === 0 || markAll.isPending} onClick={readAll}>
                Mark all read
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <Link href="/settings/notifications" aria-label="Notification preferences">
                  <Settings2 className="h-4 w-4" aria-hidden="true" />
                </Link>
              </Button>
            </div>
          </div>
          <div className="max-h-[min(28rem,70vh)] divide-y divide-border overflow-y-auto">
            {recent.isLoading ? (
              <div className="space-y-3 p-4" aria-busy="true">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : recent.isError ? (
              <p role="alert" className="px-4 py-6 text-sm text-destructive">
                Notifications could not be loaded.
              </p>
            ) : recent.data && recent.data.notifications.length > 0 ? (
              recent.data.notifications.map((item) => (
                <NotificationRow key={item.id} item={item} timeZone={timeZone} onOpen={openItem} compact />
              ))
            ) : (
              <div className="px-4 py-10 text-center">
                <Bell className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium">You are all caught up</p>
                <p className="mt-1 text-sm text-muted-foreground">Invoice, payment, settlement, and security alerts appear here.</p>
              </div>
            )}
          </div>
          <div className="border-t border-border px-4 py-2 text-center">
            <Link href="/notifications" className="text-sm font-medium text-primary hover:underline">
              View all notifications
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
