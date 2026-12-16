"use client";

import type { NotificationPreferences } from "@suitrade/types";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { PageError } from "@/features/businesses/states";
import { ApiError } from "@/lib/api";
import { usePreferences, useUpdatePreferences } from "./hooks";

type Editable = Omit<NotificationPreferences, "updatedAt">;
type ToggleKey = Exclude<keyof Editable, "timezone">;

const channels: Array<{ key: ToggleKey; label: string; help: string }> = [
  { key: "inAppEnabled", label: "In-app notifications", help: "Show alerts in the bell and the notification center." },
  { key: "emailEnabled", label: "Email", help: "Email invoice, payment, settlement, reminder, and security alerts. Emails never include amounts or wallet addresses." },
];

const categories: Array<{ key: ToggleKey; label: string; help: string }> = [
  { key: "invoiceAlerts", label: "Invoices", help: "Issued, cancelled, due soon, and overdue." },
  { key: "paymentAlerts", label: "Payments", help: "Verified payments, partial payments, failed verification, and expiring payment requests." },
  { key: "settlementAlerts", label: "Settlements", help: "Requested, processing, completed, and failed payouts." },
  { key: "reconciliationAlerts", label: "Reconciliation", help: "Discrepancies found and resolved." },
  { key: "securityAlerts", label: "Security", help: "New sign-ins, wallet changes, role and ownership changes. We recommend keeping these on." },
];

const preferredZones = [
  "UTC",
  "Africa/Kampala",
  "Africa/Nairobi",
  "Africa/Dar_es_Salaam",
  "Africa/Kigali",
  "Africa/Lagos",
  "Africa/Accra",
  "Africa/Johannesburg",
  "Africa/Cairo",
  "Europe/London",
];

function allZones(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  const rest = intl.supportedValuesOf?.("timeZone") ?? [];
  return [...preferredZones, ...rest.filter((zone) => !preferredZones.includes(zone))];
}

function Toggle({
  id,
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-4">
      <div>
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-help`} className="mt-1 text-sm text-muted-foreground">
          {help}
        </p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={`${id}-help`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
          checked ? "bg-primary" : "bg-border"
        }`}
      >
        <span className="sr-only">{checked ? "On" : "Off"}</span>
        <span
          aria-hidden="true"
          className={`inline-block h-5 w-5 rounded-full bg-card shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`}
        />
      </button>
    </div>
  );
}

export function NotificationPreferencesView() {
  const preferences = usePreferences();
  const update = useUpdatePreferences();
  const [draft, setDraft] = useState<Editable | null>(null);
  const zones = useMemo(allZones, []);

  useEffect(() => {
    if (preferences.data && !draft) {
      const { updatedAt: _updatedAt, ...editable } = preferences.data;
      setDraft(editable);
    }
  }, [preferences.data, draft]);

  if (preferences.isLoading || (!draft && !preferences.isError)) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (preferences.isError || !draft || !preferences.data) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageError message="Notification preferences could not be loaded. Refresh the page and try again." />
      </div>
    );
  }

  const saved = preferences.data;
  const changes = (Object.keys(draft) as Array<keyof Editable>).reduce<Partial<Editable>>((acc, key) => {
    if (draft[key] !== saved[key]) return { ...acc, [key]: draft[key] };
    return acc;
  }, {});
  const dirty = Object.keys(changes).length > 0;
  const nothingOn = !draft.inAppEnabled && !draft.emailEnabled;

  function set<K extends keyof Editable>(key: K, value: Editable[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  }

  function save() {
    update.mutate(changes, {
      onSuccess: () => toast.success("Notification preferences saved"),
      onError: (error) => toast.error(error instanceof ApiError ? error.message : "Preferences could not be saved"),
    });
  }

  return (
    <div className="mx-auto max-w-3xl pb-24">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">
        <Link href="/settings" className="hover:underline">
          Settings
        </Link>
      </p>
      <h1 className="mt-2 font-serif text-4xl">Notification preferences</h1>
      <p className="mt-2 text-sm text-muted-foreground">Choose how SuiTrade tells you about activity on your account and businesses.</p>

      <h2 className="mt-8 text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">Channels</h2>
      <Card className="mt-3 divide-y divide-border">
        {channels.map((item) => (
          <Toggle
            key={item.key}
            id={`pref-${item.key}`}
            label={item.label}
            help={item.help}
            checked={draft[item.key]}
            onChange={(value) => set(item.key, value)}
          />
        ))}
      </Card>
      {nothingOn ? (
        <p role="status" className="mt-3 rounded-md border border-warning/30 bg-[#f8efd8] px-4 py-3 text-sm text-warning">
          With both channels off you will not receive any alerts, including security alerts.
        </p>
      ) : null}

      <h2 className="mt-8 text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">Alert types</h2>
      <Card className="mt-3 divide-y divide-border">
        {categories.map((item) => (
          <Toggle
            key={item.key}
            id={`pref-${item.key}`}
            label={item.label}
            help={item.help}
            checked={draft[item.key]}
            onChange={(value) => set(item.key, value)}
          />
        ))}
      </Card>

      <h2 className="mt-8 text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">Time zone</h2>
      <Card className="mt-3 px-5 py-4">
        <Label htmlFor="pref-timezone">Show dates and times in</Label>
        <select
          id="pref-timezone"
          className="mt-2 h-10 w-full rounded-md border border-border bg-card px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-80"
          value={draft.timezone}
          onChange={(event) => set("timezone", event.target.value)}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <p className="mt-2 text-sm text-muted-foreground">Times are stored in UTC. Invoice due dates are shown as the calendar date on the invoice.</p>
      </Card>

      <div className="fixed inset-x-0 bottom-0 border-t border-border bg-card/95 px-4 py-3 backdrop-blur lg:left-[16.5rem]">
        <div className="mx-auto flex max-w-3xl items-center justify-end gap-2">
          {dirty ? <p className="mr-auto text-sm text-muted-foreground">You have unsaved changes</p> : null}
          <Button
            variant="outline"
            disabled={!dirty || update.isPending}
            onClick={() => {
              const { updatedAt: _updatedAt, ...editable } = saved;
              setDraft(editable);
            }}
          >
            Discard
          </Button>
          <Button disabled={!dirty || update.isPending} onClick={save}>
            {update.isPending ? "Saving" : "Save preferences"}
          </Button>
        </div>
      </div>
    </div>
  );
}
