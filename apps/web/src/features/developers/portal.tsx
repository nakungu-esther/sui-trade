"use client";

import {
  apiKeyPermissionLabels,
  apiKeyPermissions,
  roleHasPermission,
  sandboxScenarios,
  webhookDeliveryStatuses,
  webhookEventDescriptions,
  webhookEventTypes,
  type ApiKeyPermission,
} from "@suitrade/shared";
import type {
  ApiKeyRecord,
  ApiUsageSummary,
  BusinessProfile,
  CreatedApiKey,
  CreatedWebhookEndpoint,
  WebhookDeliveryRecord,
  WebhookEndpointRecord,
  WebhookTestResult,
} from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { errorText, formatDate, selectClass } from "@/features/disputes/shared";

type Overview = {
  apiBaseUrl: string;
  liveKeysEnabled: boolean;
  sandbox: { id: string; name: string; createdAt: string } | null;
  activeKeys: number;
  endpoints: number;
  failingDeliveries: number;
  rateLimits: { perKeyPerMinute: number; perBusinessPerMinute: number };
};

const tabs = ["overview", "keys", "webhooks", "deliveries", "sandbox", "usage"] as const;
type Tab = (typeof tabs)[number];
const tabLabels: Record<Tab, string> = {
  overview: "Overview",
  keys: "API keys",
  webhooks: "Webhooks",
  deliveries: "Delivery history",
  sandbox: "Sandbox",
  usage: "Usage",
};

export function DeveloperPortal({ initialBusinessId, initialTab }: { initialBusinessId?: string; initialTab?: string }) {
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => api<{ businesses: BusinessProfile[] }>("/api/businesses/me") });
  const manageable = (businesses.data?.businesses ?? []).filter((business) => roleHasPermission(business.viewerRole, "developer:manage"));
  const [chosen, setChosen] = useState<string | undefined>(initialBusinessId);
  const businessId = manageable.find((business) => business.id === chosen)?.id ?? manageable[0]?.id;
  const [tab, setTab] = useState<Tab>(tabs.includes(initialTab as Tab) ? (initialTab as Tab) : "overview");

  return (
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Developers</p>
      <h1 className="mt-2 font-serif text-4xl">Merchant API and webhooks</h1>
      <p className="mt-3 max-w-3xl text-sm text-muted-foreground">
        Connect your systems to SuiTrade Africa. In this release only sandbox (TEST) keys work: they read and write a separate sandbox business that
        holds simulated data. Live keys can be created but every request with one is refused.
      </p>
      <div className="mt-4 flex flex-wrap gap-3 text-sm">
        <Link className="underline" href="/dashboard/developers/docs">
          API reference and guides
        </Link>
      </div>

      {businesses.isLoading ? <PageSkeleton /> : null}
      {businesses.isError ? <PageError message={errorText(businesses.error, "Businesses could not be loaded")} /> : null}
      {businesses.data && manageable.length === 0 ? (
        <Card className="mt-6 p-5 text-sm">Only business owners and administrators can manage API keys and webhooks.</Card>
      ) : null}

      {businessId ? (
        <>
          <div className="mt-6 flex flex-wrap items-end gap-4">
            {manageable.length > 1 ? (
              <div className="w-72">
                <Label htmlFor="developer-business">Business</Label>
                <select id="developer-business" className={selectClass} value={businessId} onChange={(event) => setChosen(event.target.value)}>
                  {manageable.map((business) => (
                    <option key={business.id} value={business.id}>
                      {business.businessName}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="font-medium">{manageable[0]?.businessName}</p>
            )}
          </div>
          <nav aria-label="Developer sections" className="mt-6 flex flex-wrap gap-2 border-b border-border pb-2">
            {tabs.map((name) => (
              <Button key={name} size="sm" variant={tab === name ? "default" : "ghost"} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>
                {tabLabels[name]}
              </Button>
            ))}
          </nav>
          <div className="mt-6">
            {tab === "overview" ? <OverviewPanel businessId={businessId} /> : null}
            {tab === "keys" ? <KeysPanel businessId={businessId} /> : null}
            {tab === "webhooks" ? <WebhooksPanel businessId={businessId} /> : null}
            {tab === "deliveries" ? <DeliveriesPanel businessId={businessId} /> : null}
            {tab === "sandbox" ? <SandboxPanel businessId={businessId} /> : null}
            {tab === "usage" ? <UsagePanel businessId={businessId} /> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

const base = (businessId: string) => `/api/developer/businesses/${businessId}`;
const post = <T,>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

function SecretOnce({ label, secret, onDone }: { label: string; secret: string; onDone: () => void }) {
  return (
    <Card className="border-warning p-5" role="alert">
      <h3 className="font-medium">{label}</h3>
      <p className="mt-1 text-sm text-muted-foreground">Copy it now and store it in your secret manager. It will not be shown again; SuiTrade keeps only a hash.</p>
      <code className="mt-3 block break-all rounded-md bg-muted p-3 font-mono text-sm">{secret}</code>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard?.writeText(secret).then(() => toast.success("Copied"));
          }}
        >
          Copy
        </Button>
        <Button size="sm" onClick={onDone}>
          I have stored it
        </Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- overview

function OverviewPanel({ businessId }: { businessId: string }) {
  const overview = useQuery({ queryKey: ["developer-overview", businessId], queryFn: () => api<Overview>(`${base(businessId)}/overview`) });
  if (overview.isLoading) return <PageSkeleton />;
  if (overview.isError || !overview.data) return <PageError message={errorText(overview.error, "The overview could not be loaded")} />;
  const data = overview.data;
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Active keys" value={String(data.activeKeys)} />
        <Stat label="Webhook endpoints" value={String(data.endpoints)} />
        <Stat label="Failed or exhausted deliveries" value={String(data.failingDeliveries)} />
      </div>
      <Card className="p-5 text-sm">
        <h2 className="font-medium">Getting started</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          <li>Create a TEST key under API keys. The first TEST key creates your sandbox business{data.sandbox ? ` (${data.sandbox.name})` : ""}.</li>
          <li>
            Call the API at <code className="font-mono">{data.apiBaseUrl}</code> with <code className="font-mono">Authorization: Bearer sk_test_…</code>.
          </li>
          <li>Register a webhook endpoint, then use “Send test event” to check your signature verification.</li>
          <li>Create and issue a sandbox invoice, then simulate payment and settlement events from the Sandbox tab.</li>
        </ol>
        <p className="mt-4 text-muted-foreground">
          Rate limits: {data.rateLimits.perKeyPerMinute} requests per minute per key and {data.rateLimits.perBusinessPerMinute} per business across all keys.
          Live keys: {data.liveKeysEnabled ? "enabled" : "disabled in this release"}.
        </p>
      </Card>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-2 font-serif text-3xl">{value}</p>
    </Card>
  );
}

// ---------------------------------------------------------------- keys

function KeyStatusBadge({ apiKey }: { apiKey: ApiKeyRecord }) {
  if (apiKey.status === "REVOKED") return <Badge tone="neutral">Revoked</Badge>;
  if (apiKey.status === "EXPIRED") return <Badge tone="neutral">Expired</Badge>;
  if (!apiKey.usable) return <Badge tone="warning">Created, refused (live disabled)</Badge>;
  return <Badge tone="success">Active</Badge>;
}

function KeysPanel({ businessId }: { businessId: string }) {
  const client = useQueryClient();
  const keys = useQuery({ queryKey: ["api-keys", businessId], queryFn: () => api<{ apiKeys: ApiKeyRecord[] }>(`${base(businessId)}/api-keys`) });
  const [secret, setSecret] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<"TEST" | "LIVE">("TEST");
  const [name, setName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [permissions, setPermissions] = useState<ApiKeyPermission[]>(["business:read", "invoices:read", "invoices:write"]);
  const refresh = () => client.invalidateQueries({ queryKey: ["api-keys", businessId] });

  const create = useMutation({
    mutationFn: () =>
      post<CreatedApiKey>(`${base(businessId)}/api-keys`, { environment, name, permissions, ...(expiresInDays ? { expiresInDays: Number(expiresInDays) } : {}) }),
    onSuccess: (data) => {
      setSecret(data.secret);
      setName("");
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The key could not be created")),
  });
  const revoke = useMutation({
    mutationFn: (input: { id: string; reason: string }) => post(`${base(businessId)}/api-keys/${input.id}/revoke`, { reason: input.reason }),
    onSuccess: () => {
      toast.success("Key revoked. Requests with it are refused from now on.");
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The key could not be revoked")),
  });
  const rotate = useMutation({
    mutationFn: (input: { id: string; overlapMinutes: number }) => post<CreatedApiKey>(`${base(businessId)}/api-keys/${input.id}/rotate`, { overlapMinutes: input.overlapMinutes }),
    onSuccess: (data) => {
      setSecret(data.secret);
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The key could not be rotated")),
  });

  return (
    <div className="grid gap-4">
      {secret ? <SecretOnce label="Your new API key" secret={secret} onDone={() => setSecret(null)} /> : null}
      <Card className="p-5">
        <h2 className="font-medium">Create a key</h2>
        <form
          className="mt-4 grid gap-4 md:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <div>
            <Label htmlFor="key-name">Name</Label>
            <Input id="key-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Order system" required minLength={2} maxLength={80} />
          </div>
          <div>
            <Label htmlFor="key-env">Environment</Label>
            <select id="key-env" className={selectClass} value={environment} onChange={(event) => setEnvironment(event.target.value as "TEST" | "LIVE")}>
              <option value="TEST">TEST (sandbox, simulated data)</option>
              <option value="LIVE">LIVE (created but refused in this release)</option>
            </select>
          </div>
          <div>
            <Label htmlFor="key-expiry">Expires after (days, optional)</Label>
            <Input id="key-expiry" type="number" min={1} max={730} value={expiresInDays} onChange={(event) => setExpiresInDays(event.target.value)} />
          </div>
          <fieldset className="md:col-span-2">
            <legend className="text-sm font-medium">Permissions</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {apiKeyPermissions.map((permission) => (
                <label key={permission} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={permissions.includes(permission)}
                    onChange={(event) => setPermissions(event.target.checked ? [...permissions, permission] : permissions.filter((item) => item !== permission))}
                  />
                  <span>
                    <code className="font-mono">{permission}</code> · {apiKeyPermissionLabels[permission]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="md:col-span-2">
            <Button type="submit" disabled={create.isPending || permissions.length === 0}>
              Create key
            </Button>
          </div>
        </form>
      </Card>

      <Card className="overflow-x-auto p-0">
        {keys.isLoading ? <PageSkeleton /> : null}
        {keys.isError ? <PageError message={errorText(keys.error, "Keys could not be loaded")} /> : null}
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted-foreground">
            <tr>
              <th className="p-3">Name</th>
              <th className="p-3">Key</th>
              <th className="p-3">Status</th>
              <th className="p-3">Permissions</th>
              <th className="p-3">Last used</th>
              <th className="p-3">Expires</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {keys.data?.apiKeys.map((apiKey) => (
              <tr key={apiKey.id} className="border-b border-border align-top">
                <td className="p-3">
                  {apiKey.name}
                  <p className="text-xs text-muted-foreground">by {apiKey.createdBy ?? "—"}</p>
                </td>
                <td className="p-3 font-mono text-xs">{apiKey.keyPrefix}_…</td>
                <td className="p-3">
                  <KeyStatusBadge apiKey={apiKey} />
                  {apiKey.revokeReason ? <p className="mt-1 text-xs text-muted-foreground">{apiKey.revokeReason}</p> : null}
                </td>
                <td className="p-3 text-xs">{apiKey.permissions.join(", ")}</td>
                <td className="p-3 text-xs">{formatDate(apiKey.lastUsedAt)}</td>
                <td className="p-3 text-xs">{apiKey.expiresAt ? formatDate(apiKey.expiresAt) : "Never"}</td>
                <td className="p-3">
                  {apiKey.status === "ACTIVE" ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const answer = window.prompt("Keep the old key working for how many minutes? (0 revokes it now)", "60");
                          if (answer === null) return;
                          const minutes = Number(answer);
                          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
                            toast.error("Enter whole minutes between 0 and 1440");
                            return;
                          }
                          rotate.mutate({ id: apiKey.id, overlapMinutes: minutes });
                        }}
                      >
                        Rotate
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => {
                          const reason = window.prompt("Why are you revoking this key? Revocation is immediate and permanent.");
                          if (reason && reason.trim().length >= 3) revoke.mutate({ id: apiKey.id, reason: reason.trim() });
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {keys.data && keys.data.apiKeys.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No keys yet.</p> : null}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- webhooks

function WebhooksPanel({ businessId }: { businessId: string }) {
  const client = useQueryClient();
  const endpoints = useQuery({ queryKey: ["webhook-endpoints", businessId], queryFn: () => api<{ endpoints: WebhookEndpointRecord[] }>(`${base(businessId)}/webhook-endpoints`) });
  const [secret, setSecret] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(["invoice.created", "invoice.issued", "payment.confirmed"]);
  const refresh = () => client.invalidateQueries({ queryKey: ["webhook-endpoints", businessId] });

  const create = useMutation({
    mutationFn: () => post<CreatedWebhookEndpoint>(`${base(businessId)}/webhook-endpoints`, { environment: "TEST", url, description, events }),
    onSuccess: (data) => {
      setSecret(data.signingSecret);
      setUrl("");
      setDescription("");
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The endpoint could not be registered")),
  });
  const update = useMutation({
    mutationFn: (input: { id: string; body: Record<string, unknown> }) => api(`${base(businessId)}/webhook-endpoints/${input.id}`, { method: "PATCH", body: JSON.stringify(input.body) }),
    onSuccess: () => void refresh(),
    onError: (error) => toast.error(errorText(error, "The endpoint could not be updated")),
  });
  const rotate = useMutation({
    mutationFn: (id: string) => post<CreatedWebhookEndpoint>(`${base(businessId)}/webhook-endpoints/${id}/rotate-secret`),
    onSuccess: (data) => {
      setSecret(data.signingSecret);
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The secret could not be rotated")),
  });
  const test = useMutation({
    mutationFn: (id: string) => post<WebhookTestResult>(`${base(businessId)}/webhook-endpoints/${id}/test`),
    onSuccess: (result) => {
      if (result.delivered) toast.success(`Delivered: HTTP ${result.responseStatus} in ${result.durationMs} ms`);
      else toast.error(`Not delivered: ${result.error ?? `HTTP ${result.responseStatus}`}`);
      void refresh();
    },
    onError: (error) => toast.error(errorText(error, "The test event could not be sent")),
  });

  return (
    <div className="grid gap-4">
      {secret ? <SecretOnce label="Signing secret" secret={secret} onDone={() => setSecret(null)} /> : null}
      <Card className="p-5">
        <h2 className="font-medium">Register a sandbox endpoint</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          HTTPS is required (except in local development). Private, loopback and cloud metadata addresses are refused, and redirects are not followed.
        </p>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="hook-url">URL</Label>
              <Input id="hook-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/webhooks/suitrade" required />
            </div>
            <div>
              <Label htmlFor="hook-description">Description (optional)</Label>
              <Input id="hook-description" value={description} maxLength={200} onChange={(event) => setDescription(event.target.value)} />
            </div>
          </div>
          <EventPicker selected={events} onChange={setEvents} />
          <div>
            <Button type="submit" disabled={create.isPending || events.length === 0}>
              Register endpoint
            </Button>
          </div>
        </form>
      </Card>

      {endpoints.isLoading ? <PageSkeleton /> : null}
      {endpoints.isError ? <PageError message={errorText(endpoints.error, "Endpoints could not be loaded")} /> : null}
      {endpoints.data?.endpoints.map((endpoint) => (
        <Card key={endpoint.id} className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="break-all font-mono text-sm">{endpoint.url}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {endpoint.environment} · {endpoint.description ?? "No description"} · last success {formatDate(endpoint.lastSuccessAt)} · last failure{" "}
                {formatDate(endpoint.lastFailureAt)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={endpoint.status === "ACTIVE" ? (endpoint.consecutiveFailures > 0 ? "warning" : "success") : "neutral"}>
                {endpoint.status === "ACTIVE" ? (endpoint.consecutiveFailures > 0 ? `${endpoint.consecutiveFailures} failures in a row` : "Healthy") : "Disabled"}
              </Badge>
              {endpoint.previousSecretActiveUntil ? <Badge tone="warning">Old secret valid until {formatDate(endpoint.previousSecretActiveUntil)}</Badge> : null}
            </div>
          </div>
          <p className="mt-3 text-xs">{endpoint.events.join(", ")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={endpoint.status !== "ACTIVE" || test.isPending} onClick={() => test.mutate(endpoint.id)}>
              Send test event
            </Button>
            <Button size="sm" variant="outline" onClick={() => rotate.mutate(endpoint.id)}>
              Rotate secret
            </Button>
            <EditEvents endpoint={endpoint} onSave={(next) => update.mutate({ id: endpoint.id, body: { events: next } })} />
            <Button
              size="sm"
              variant={endpoint.status === "ACTIVE" ? "destructive" : "default"}
              onClick={() => update.mutate({ id: endpoint.id, body: { status: endpoint.status === "ACTIVE" ? "DISABLED" : "ACTIVE" } })}
            >
              {endpoint.status === "ACTIVE" ? "Disable" : "Enable"}
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}

function EventPicker({ selected, onChange }: { selected: string[]; onChange: (next: string[]) => void }) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">Events</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {webhookEventTypes.map((type) => (
          <label key={type} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={selected.includes(type)} onChange={(event) => onChange(event.target.checked ? [...selected, type] : selected.filter((item) => item !== type))} />
            <span>
              <code className="font-mono">{type}</code>
              <span className="block text-xs text-muted-foreground">{webhookEventDescriptions[type]}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function EditEvents({ endpoint, onSave }: { endpoint: WebhookEndpointRecord; onSave: (events: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState(endpoint.events);
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Edit events
      </Button>
    );
  return (
    <div className="w-full rounded-md border border-border p-3">
      <EventPicker selected={events} onChange={setEvents} />
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          disabled={events.length === 0}
          onClick={() => {
            onSave(events);
            setOpen(false);
          }}
        >
          Save events
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- deliveries

function DeliveryBadge({ status }: { status: string }) {
  const tone = status === "DELIVERED" ? "success" : status === "EXHAUSTED" ? "danger" : status === "FAILED" ? "warning" : "neutral";
  return <Badge tone={tone}>{status}</Badge>;
}

function DeliveriesPanel({ businessId }: { businessId: string }) {
  const client = useQueryClient();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<string | null>(null);
  const query = new URLSearchParams({ page: String(page), limit: "20", ...(status ? { status } : {}) }).toString();
  const deliveries = useQuery({
    queryKey: ["webhook-deliveries", businessId, query],
    queryFn: () => api<{ deliveries: WebhookDeliveryRecord[]; total: number; page: number; limit: number }>(`${base(businessId)}/webhook-deliveries?${query}`),
  });
  const detail = useQuery({
    queryKey: ["webhook-delivery", businessId, opened],
    enabled: Boolean(opened),
    queryFn: () => api<{ delivery: WebhookDeliveryRecord; payload: unknown }>(`${base(businessId)}/webhook-deliveries/${opened}`),
  });
  const retry = useMutation({
    mutationFn: (id: string) => post<{ delivery: WebhookDeliveryRecord }>(`${base(businessId)}/webhook-deliveries/${id}/retry`),
    onSuccess: (data) => {
      if (data.delivery.deliveryStatus === "DELIVERED") toast.success("Delivered");
      else toast.error(`Still failing: ${data.delivery.lastError ?? data.delivery.deliveryStatus}`);
      void client.invalidateQueries({ queryKey: ["webhook-deliveries", businessId] });
    },
    onError: (error) => toast.error(errorText(error, "The delivery could not be retried")),
  });
  const total = deliveries.data?.total ?? 0;

  return (
    <div className="grid gap-4">
      <div className="w-60">
        <Label htmlFor="delivery-status">Status</Label>
        <select
          id="delivery-status"
          className={selectClass}
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
        >
          <option value="">All</option>
          {webhookDeliveryStatuses.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      {deliveries.isLoading ? <PageSkeleton /> : null}
      {deliveries.isError ? <PageError message={errorText(deliveries.error, "Deliveries could not be loaded")} /> : null}
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted-foreground">
            <tr>
              <th className="p-3">Event</th>
              <th className="p-3">Endpoint</th>
              <th className="p-3">Status</th>
              <th className="p-3">Attempts</th>
              <th className="p-3">Response</th>
              <th className="p-3">Next retry</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {deliveries.data?.deliveries.map((delivery) => (
              <tr key={delivery.id} className="border-b border-border align-top">
                <td className="p-3">
                  <code className="font-mono text-xs">{delivery.eventType}</code>
                  {delivery.simulated ? <Badge className="ml-2" tone="warning">SIMULATED</Badge> : null}
                  <p className="text-xs text-muted-foreground">{formatDate(delivery.createdAt)}</p>
                </td>
                <td className="max-w-56 break-all p-3 font-mono text-xs">{delivery.endpointUrl}</td>
                <td className="p-3">
                  <DeliveryBadge status={delivery.deliveryStatus} />
                </td>
                <td className="p-3">{delivery.attemptCount}</td>
                <td className="p-3 text-xs">
                  {delivery.responseStatus ? `HTTP ${delivery.responseStatus}` : "—"}
                  {delivery.lastError ? <p className="text-destructive">{delivery.lastError}</p> : null}
                </td>
                <td className="p-3 text-xs">{formatDate(delivery.nextRetryAt)}</td>
                <td className="p-3">
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setOpened(opened === delivery.id ? null : delivery.id)}>
                      {opened === delivery.id ? "Hide" : "Payload"}
                    </Button>
                    {delivery.deliveryStatus === "FAILED" || delivery.deliveryStatus === "EXHAUSTED" ? (
                      <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(delivery.id)}>
                        Retry now
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {deliveries.data && deliveries.data.deliveries.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No deliveries yet.</p> : null}
      </Card>
      {opened && detail.data ? (
        <Card className="p-5">
          <h3 className="font-medium">Event payload (exactly as delivered)</h3>
          {detail.data.delivery.responseBodySummary ? <p className="mt-2 text-xs text-muted-foreground">Response: {detail.data.delivery.responseBodySummary}</p> : null}
          <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(detail.data.payload, null, 2)}</pre>
        </Card>
      ) : null}
      <div className="flex items-center gap-3 text-sm">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <span>
          Page {page} of {Math.max(1, Math.ceil(total / 20))}
        </span>
        <Button size="sm" variant="outline" disabled={page * 20 >= total} onClick={() => setPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sandbox

function SandboxPanel({ businessId }: { businessId: string }) {
  const client = useQueryClient();
  const invoices = useQuery({
    queryKey: ["sandbox-invoices", businessId],
    queryFn: () => api<{ invoices: Array<{ id: string; invoiceNumber: string; status: string; currency: string; createdAt: string }> }>(`${base(businessId)}/sandbox/invoices`),
  });
  const [invoiceId, setInvoiceId] = useState("");
  const [scenario, setScenario] = useState<string>(sandboxScenarios[0]);
  const ensure = useMutation({
    mutationFn: () => post(`${base(businessId)}/sandbox`),
    onSuccess: () => {
      toast.success("Sandbox business ready");
      void client.invalidateQueries({ queryKey: ["developer-overview", businessId] });
    },
    onError: (error) => toast.error(errorText(error, "The sandbox could not be created")),
  });
  const simulate = useMutation({
    mutationFn: () => post<{ eventId: string; eventType: string; deliveries: number }>(`${base(businessId)}/sandbox/simulate`, { scenario, invoiceId }),
    onSuccess: (result) => {
      toast.success(`Simulated ${result.eventType}; ${result.deliveries} delivery${result.deliveries === 1 ? "" : "ies"} queued`);
      void client.invalidateQueries({ queryKey: ["webhook-deliveries", businessId] });
    },
    onError: (error) => toast.error(errorText(error, "The event could not be simulated")),
  });
  const issued = (invoices.data?.invoices ?? []).filter((invoice) => invoice.status !== "DRAFT" && invoice.status !== "CANCELLED");

  return (
    <div className="grid gap-4">
      <Card className="border-warning p-5 text-sm">
        <Badge tone="warning">SIMULATED</Badge>
        <p className="mt-3">
          The sandbox is a separate business that only TEST keys can reach. It has no members, is never verified, and cannot see your real invoices,
          payments or settlements. Simulated events are labelled <code className="font-mono">simulated: true</code>. They do not create payment or
          settlement records, do not change the invoice, and never call the blockchain or a payout provider. There is no simulated successful payout
          (<code className="font-mono">settlement.completed</code>).
        </p>
        <Button className="mt-3" size="sm" variant="outline" onClick={() => ensure.mutate()} disabled={ensure.isPending}>
          Create sandbox business
        </Button>
      </Card>
      <Card className="p-5">
        <h2 className="font-medium">Simulate an event</h2>
        <p className="mt-1 text-sm text-muted-foreground">Create and issue an invoice with a TEST key first (POST /invoices, then POST /invoices/:id/issue).</p>
        {invoices.isError ? <PageError message={errorText(invoices.error, "Sandbox invoices could not be loaded")} /> : null}
        <form
          className="mt-4 grid gap-4 md:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            simulate.mutate();
          }}
        >
          <div>
            <Label htmlFor="sim-invoice">Sandbox invoice</Label>
            <select id="sim-invoice" className={selectClass} value={invoiceId} onChange={(event) => setInvoiceId(event.target.value)} required>
              <option value="">Choose an issued invoice</option>
              {issued.map((invoice) => (
                <option key={invoice.id} value={invoice.id}>
                  {invoice.invoiceNumber} · {invoice.status} · {invoice.currency}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="sim-scenario">Event</Label>
            <select id="sim-scenario" className={selectClass} value={scenario} onChange={(event) => setScenario(event.target.value)}>
              {sandboxScenarios.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={!invoiceId || simulate.isPending}>
              Simulate
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- usage

function UsagePanel({ businessId }: { businessId: string }) {
  const [hours, setHours] = useState("24");
  const usage = useQuery({ queryKey: ["api-usage", businessId, hours], queryFn: () => api<ApiUsageSummary>(`${base(businessId)}/usage?hours=${hours}`) });
  return (
    <div className="grid gap-4">
      <div className="w-48">
        <Label htmlFor="usage-hours">Period</Label>
        <select id="usage-hours" className={selectClass} value={hours} onChange={(event) => setHours(event.target.value)}>
          <option value="1">Last hour</option>
          <option value="24">Last 24 hours</option>
          <option value="168">Last 7 days</option>
          <option value="720">Last 30 days</option>
        </select>
      </div>
      {usage.isLoading ? <PageSkeleton /> : null}
      {usage.isError ? <PageError message={errorText(usage.error, "Usage could not be loaded")} /> : null}
      {usage.data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label="Requests" value={String(usage.data.requests)} />
            <Stat label="Errors (4xx and 5xx)" value={String(usage.data.errors)} />
            <Stat label="Rate limited" value={String(usage.data.rateLimited)} />
          </div>
          <Card className="overflow-x-auto p-0">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-muted-foreground">
                <tr>
                  <th className="p-3">Time</th>
                  <th className="p-3">Request</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Key</th>
                  <th className="p-3">Duration</th>
                </tr>
              </thead>
              <tbody>
                {usage.data.recent.map((row, index) => (
                  <tr key={`${row.createdAt}-${index}`} className="border-b border-border">
                    <td className="p-3 text-xs">{formatDate(row.createdAt)}</td>
                    <td className="p-3 font-mono text-xs">
                      {row.method} {row.route}
                    </td>
                    <td className="p-3 text-xs">
                      {row.statusCode} {row.errorCode ?? ""}
                    </td>
                    <td className="p-3 font-mono text-xs">{row.keyPrefix ?? "—"}</td>
                    <td className="p-3 text-xs">{row.durationMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {usage.data.recent.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No API requests in this period.</p> : null}
          </Card>
        </>
      ) : null}
    </div>
  );
}
