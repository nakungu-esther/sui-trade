"use client";

import type { NotificationCategory } from "@suitrade/shared";
import { notificationTypeLabels } from "@suitrade/shared";
import type { NotificationItem } from "@suitrade/types";
import { FileText, Landmark, MessageSquareWarning, Scale, ShieldAlert, ShieldQuestion, Undo2, UserRound, Wallet } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

const categoryStyle: Record<NotificationCategory, { icon: typeof FileText; tone: string }> = {
  invoice: { icon: FileText, tone: "bg-[#e3edf0] text-primary" },
  payment: { icon: Wallet, tone: "bg-[#e5f4ec] text-success" },
  settlement: { icon: Landmark, tone: "bg-[#f8efd8] text-warning" },
  reconciliation: { icon: Scale, tone: "bg-muted text-foreground" },
  security: { icon: ShieldAlert, tone: "bg-[#f8e4e4] text-destructive" },
  risk: { icon: ShieldQuestion, tone: "bg-[#f8efd8] text-warning" },
  dispute: { icon: MessageSquareWarning, tone: "bg-[#f8efd8] text-warning" },
  refund: { icon: Undo2, tone: "bg-[#e3edf0] text-primary" },
  account: { icon: UserRound, tone: "bg-muted text-foreground" },
};

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "5 minutes ago" for recent items, then a date in the reader's time zone. */
export function formatWhen(iso: string, timeZone: string, now = Date.now()): { short: string; full: string } {
  const date = new Date(iso);
  const full = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);
  const seconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  let short: string;
  if (abs < 60) short = "just now";
  else if (abs < 3600) short = relative.format(Math.round(seconds / 60), "minute");
  else if (abs < 86_400) short = relative.format(Math.round(seconds / 3600), "hour");
  else if (abs < 7 * 86_400) short = relative.format(Math.round(seconds / 86_400), "day");
  else short = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(date);
  return { short, full: `${full} (${timeZone})` };
}

export function NotificationRow({
  item,
  timeZone,
  onOpen,
  compact = false,
}: {
  item: NotificationItem;
  timeZone: string;
  onOpen: (item: NotificationItem) => void;
  compact?: boolean;
}) {
  const style = categoryStyle[item.category];
  const Icon = style.icon;
  const when = formatWhen(item.createdAt, timeZone);
  const body = (
    <>
      <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full", style.tone)} aria-hidden="true">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start justify-between gap-2">
          <span className={cn("text-sm", item.read ? "text-foreground" : "font-semibold text-foreground")}>{item.title}</span>
          {!item.read ? <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" /> : null}
        </span>
        <span className={cn("mt-0.5 block text-sm text-muted-foreground", compact && "line-clamp-2")}>{item.message}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{notificationTypeLabels[item.type]}</span>
          {item.businessName ? <span aria-hidden="true">·</span> : null}
          {item.businessName ? <span>{item.businessName}</span> : null}
          <span aria-hidden="true">·</span>
          <time dateTime={item.createdAt} title={when.full}>
            {when.short}
          </time>
        </span>
      </span>
    </>
  );
  const className = cn(
    "flex w-full gap-3 px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
    !item.read && "bg-[#fbf6ec]",
  );
  if (item.link) {
    return (
      <Link href={item.link} className={className} onClick={() => onOpen(item)}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" className={className} onClick={() => onOpen(item)}>
      {body}
    </button>
  );
}
