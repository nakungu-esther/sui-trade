"use client";

import { apiKeyPermissionLabels, apiKeyPermissions, webhookEventDescriptions, webhookEventTypes, WEBHOOK_TOLERANCE_SECONDS } from "@suitrade/shared";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { selectClass, textareaClass } from "@/features/disputes/shared";

/**
 * API reference rendered from /api/v1/openapi.json, so the page cannot describe an endpoint the API
 * does not have. The console sends requests from this browser with a TEST key that is kept in memory
 * only (never stored, never sent anywhere but the API).
 */

type Operation = {
  summary: string;
  description?: string;
  tags?: string[];
  "x-required-permission"?: string;
  parameters?: Array<{ name: string; in: string; required?: boolean; description?: string; schema?: { type?: string; enum?: string[]; default?: unknown; format?: string } }>;
  requestBody?: { content: { "application/json": { schema: { $ref: string } } } };
  responses: Record<string, unknown>;
};
type OpenApi = {
  info: { title: string; version: string; description: string };
  servers: Array<{ url: string }>;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, { properties?: Record<string, { description?: string; type?: string }> ; required?: string[] }> };
  "x-error-codes": Array<{ status: number; code: string; meaning: string }>;
};

const examples: Record<string, unknown> = {
  CreateInvoice: {
    invoiceNumber: "INV-1001",
    buyerName: "David Okello",
    buyerEmail: "david@buyer.example",
    buyerCountry: "KE",
    issueDate: "2026-12-21",
    dueDate: "2027-01-20",
    currency: "USD",
    items: [{ description: "Arabica coffee, 60 kg bag", quantity: "2", unitPrice: "180.00" }],
    tax: "0",
    discount: "0",
  },
  CreatePaymentLink: { title: "Deposit for container", amount: "250.00", currency: "USD" },
};

const sampleInvoice = {
  success: true,
  data: {
    id: "8f0c2f6e-4d3b-4a0e-9f61-3d2b1c0a9e77",
    object: "invoice",
    invoiceNumber: "INV-1001",
    status: "DRAFT",
    currency: "USD",
    subtotal: "360.00",
    tax: "0.00",
    discount: "0.00",
    total: "360.00",
    issueDate: "2026-12-21",
    dueDate: "2027-01-20",
    buyer: { name: "David Okello", company: null, country: "KE" },
    items: [{ description: "Arabica coffee, 60 kg bag", quantity: "2", unitPrice: "180.00", lineTotal: "360.00" }],
    notes: null,
    terms: null,
    createdAt: "2026-12-21T09:00:00.000Z",
    updatedAt: "2026-12-21T09:00:00.000Z",
  },
};

const sampleError = { success: false, error: { code: "INSUFFICIENT_PERMISSION", message: "This API key does not have the invoices:write permission", details: { required: "invoices:write" }, requestId: "…" } };

const verifySample = `import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody: the exact bytes received (Buffer), before JSON.parse
export function verify(rawBody, header, secret, toleranceSeconds = ${WEBHOOK_TOLERANCE_SECONDS}) {
  let t = null;
  const signatures = [];
  for (const part of (header ?? "").split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") t = Number(value);
    if (key === "v1") signatures.push(value);
  }
  if (!t || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false; // stale: possible replay
  const expected = createHmac("sha256", secret).update(\`\${t}.\`).update(rawBody).digest();
  return signatures.some((hex) => {
    const actual = Buffer.from(hex, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
// Then: ignore event.id values you have already processed, and answer 2xx within 10 seconds.`;

export function ApiDocs() {
  const spec = useQuery({
    queryKey: ["openapi"],
    queryFn: async () => {
      const response = await fetch("/api/v1/openapi.json", { credentials: "omit" });
      if (!response.ok) throw new Error("The API description could not be loaded");
      return (await response.json()) as OpenApi;
    },
  });

  return (
    <div className="mx-auto max-w-6xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Developers</p>
      <h1 className="mt-2 font-serif text-4xl">API reference and guides</h1>
      <p className="mt-3 text-sm">
        <Link className="underline" href="/dashboard/developers">
          Back to keys and webhooks
        </Link>{" "}
        ·{" "}
        <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
          OpenAPI 3.1 document
        </a>
      </p>
      <nav aria-label="On this page" className="mt-4 flex flex-wrap gap-3 text-sm">
        {["authentication", "keys", "endpoints", "console", "errors", "limits", "idempotency", "webhooks", "signatures", "sandbox"].map((id) => (
          <a key={id} className="underline" href={`#${id}`}>
            {id[0]!.toUpperCase() + id.slice(1)}
          </a>
        ))}
      </nav>

      {spec.isLoading ? <PageSkeleton /> : null}
      {spec.isError ? <PageError message="The API description could not be loaded" /> : null}
      {spec.data ? <Reference spec={spec.data} /> : null}
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mt-10 scroll-mt-6">
      <h2 className="font-serif text-2xl">{title}</h2>
      <div className="mt-3 grid gap-3 text-sm">{children}</div>
    </section>
  );
}

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">{children}</pre>;
}

function Reference({ spec }: { spec: OpenApi }) {
  const baseUrl = spec.servers[0]?.url ?? "/api/v1";
  const operations = Object.entries(spec.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ path, method: method.toUpperCase(), operation })));
  return (
    <>
      <Card className="mt-6 border-warning p-5 text-sm">
        <Badge tone="warning">Sandbox only</Badge>
        <p className="mt-2 whitespace-pre-line">{spec.info.description}</p>
        <p className="mt-2 text-muted-foreground">
          Base URL: <code className="font-mono">{baseUrl}</code> · {spec.info.version}
        </p>
      </Card>

      <Section id="authentication" title="Authentication">
        <p>Send your key in the Authorization header on every request. Session cookies are never accepted by the API, and keys are never accepted by the dashboard.</p>
        <Code>{`curl ${baseUrl}/business/profile \\\n  -H "Authorization: Bearer sk_test_XXXXXXXXXXXX_…"`}</Code>
        <p>Keep keys on your server. Never put them in a browser, a mobile app or a repository. If a key leaks, revoke it in the portal: revocation takes effect on the next request.</p>
      </Section>

      <Section id="keys" title="API keys and permissions">
        <p>
          Keys look like <code className="font-mono">sk_test_Ab12Cd34Ef56_…</code>. The first 20 characters are the public prefix shown in the portal and in usage
          records. The full key is shown once; SuiTrade stores only a SHA-256 hash. Keys can expire, can be rotated (optionally keeping the old key working for up to
          24 hours), and are scoped to one business and environment.
        </p>
        <ul className="list-disc pl-5">
          {apiKeyPermissions.map((permission) => (
            <li key={permission}>
              <code className="font-mono">{permission}</code>: {apiKeyPermissionLabels[permission]}
            </li>
          ))}
        </ul>
      </Section>

      <Section id="endpoints" title="Endpoints">
        {operations.map(({ path, method, operation }) => (
          <Card key={`${method} ${path}`} className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={method === "GET" ? "neutral" : "warning"}>{method}</Badge>
              <code className="font-mono">{path}</code>
              {operation["x-required-permission"] ? <span className="text-xs text-muted-foreground">requires {operation["x-required-permission"]}</span> : null}
            </div>
            <p className="mt-2 font-medium">{operation.summary}</p>
            {operation.description ? <p className="mt-1 text-muted-foreground">{operation.description}</p> : null}
            {operation.parameters && operation.parameters.length > 0 ? (
              <table className="mt-3 w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1">Parameter</th>
                    <th className="py-1">In</th>
                    <th className="py-1">Type</th>
                    <th className="py-1">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {operation.parameters.map((parameter) => (
                    <tr key={`${parameter.in}-${parameter.name}`} className="border-t border-border">
                      <td className="py-1 font-mono">
                        {parameter.name}
                        {parameter.required ? " *" : ""}
                      </td>
                      <td className="py-1">{parameter.in}</td>
                      <td className="py-1">{parameter.schema?.enum ? parameter.schema.enum.join(" | ") : (parameter.schema?.format ?? parameter.schema?.type ?? "string")}</td>
                      <td className="py-1">{parameter.description ?? (parameter.schema?.default !== undefined ? `Default ${String(parameter.schema.default)}` : "")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            {operation.requestBody ? (
              <details className="mt-3">
                <summary className="cursor-pointer">Example request body</summary>
                <Code>{JSON.stringify(examples[operation.requestBody.content["application/json"].schema.$ref.split("/").pop() ?? ""] ?? {}, null, 2)}</Code>
              </details>
            ) : null}
          </Card>
        ))}
        <details>
          <summary className="cursor-pointer">Example response (POST /invoices)</summary>
          <Code>{JSON.stringify(sampleInvoice, null, 2)}</Code>
        </details>
        <p className="text-muted-foreground">
          Lists return <code className="font-mono">{`{ object: "list", items, page, limit, total, hasMore }`}</code>. Amounts are decimal strings, never
          floating-point numbers. Buyer email and address, payer wallet addresses and provider references are not returned.
        </p>
      </Section>

      <Section id="console" title="Try it">
        <Console spec={spec} />
      </Section>

      <Section id="errors" title="Errors">
        <Code>{JSON.stringify(sampleError, null, 2)}</Code>
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1">Status</th>
              <th className="py-1">Code</th>
              <th className="py-1">Meaning</th>
            </tr>
          </thead>
          <tbody>
            {spec["x-error-codes"].map((entry) => (
              <tr key={entry.code} className="border-t border-border">
                <td className="py-1">{entry.status}</td>
                <td className="py-1 font-mono">{entry.code}</td>
                <td className="py-1">{entry.meaning}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section id="limits" title="Rate limits">
        <p>
          Requests are limited per key and per business across all of its keys, in one-minute windows (the portal overview shows the current numbers). A refused
          request returns 429 RATE_LIMITED with <code className="font-mono">details.scope</code> of key, business or ip, and RateLimit headers say when to retry.
          Back off exponentially; do not create more keys to raise the limit, because the business budget is shared.
        </p>
      </Section>

      <Section id="idempotency" title="Idempotency">
        <p>
          Every POST accepts an <code className="font-mono">Idempotency-Key</code> header (8–128 letters, digits, _ or -). Within 24 hours, the same key and body
          return the original response with <code className="font-mono">Idempotency-Replayed: true</code>; the same key with a different body returns 409
          IDEMPOTENCY_CONFLICT; a request still running returns 409 IDEMPOTENCY_IN_PROGRESS. Keys are scoped to your business and to the method and path.
        </p>
        <Code>{`curl -X POST ${baseUrl}/invoices \\\n  -H "Authorization: Bearer $SUITRADE_KEY" \\\n  -H "Idempotency-Key: order-1001-create" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(examples.CreateInvoice)}'`}</Code>
      </Section>

      <Section id="webhooks" title="Webhook events">
        <p>
          Events are produced by SuiTrade&apos;s backend after a change is saved. <code className="font-mono">payment.confirmed</code> is only sent after the backend
          verified the transaction on chain. Each event has a unique id; deliveries are retried with exponential backoff (about 30 s, 1 min, 2 min… up to 6 hours
          apart) and stop after the maximum attempts, after which you can retry from the portal. Answer 2xx within 10 seconds. Redirects are not followed.
        </p>
        <table className="w-full text-left text-xs">
          <tbody>
            {webhookEventTypes.map((type) => (
              <tr key={type} className="border-t border-border">
                <td className="py-1 pr-3 font-mono">{type}</td>
                <td className="py-1">{webhookEventDescriptions[type]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section id="signatures" title="Verifying signatures">
        <p>Each delivery carries these headers:</p>
        <Code>{`SuiTrade-Event-Id: 2b4f…            (same as the payload id)\nSuiTrade-Event-Type: invoice.created\nSuiTrade-Timestamp: 1766300000\nSuiTrade-Signature: t=1766300000,v1=5f2b…[,v1=…]`}</Code>
        <p>
          The signature is HMAC-SHA256 of <code className="font-mono">{"${timestamp}.${rawBody}"}</code> with your endpoint&apos;s signing secret. After a rotation, the
          header carries a v1 for the new and the previous secret for 24 hours. Reject timestamps more than {WEBHOOK_TOLERANCE_SECONDS} seconds from your clock,
          and ignore event ids you have already processed.
        </p>
        <Code>{verifySample}</Code>
      </Section>

      <Section id="sandbox" title="Sandbox">
        <ol className="list-decimal space-y-1 pl-5">
          <li>Create a TEST key. Your sandbox business is created with it and holds only simulated data.</li>
          <li>Create an invoice with POST /invoices and issue it with POST /invoices/:id/issue.</li>
          <li>Register a webhook endpoint and send a test event.</li>
          <li>On the Sandbox tab, simulate payment.pending, payment.confirmed, payment.failed, invoice.paid, settlement.quoted, settlement.processing or settlement.failed.</li>
        </ol>
        <p className="text-muted-foreground">
          Simulated events say <code className="font-mono">simulated: true</code> and use ids starting with <code className="font-mono">sim_</code>. They do not create
          payment or settlement records, so GET /payments stays empty in the sandbox. There is no simulated successful payout.
        </p>
      </Section>
    </>
  );
}

function Console({ spec }: { spec: OpenApi }) {
  const operations = Object.entries(spec.paths)
    .filter(([path]) => path !== "/openapi.json")
    .flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ key: `${method.toUpperCase()} ${path}`, path, method: method.toUpperCase(), operation })));
  const [apiKey, setApiKey] = useState("");
  const [selected, setSelected] = useState(operations[0]?.key ?? "");
  const [id, setId] = useState("");
  const [queryString, setQueryString] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const current = operations.find((operation) => operation.key === selected);
  const schemaName = current?.operation.requestBody?.content["application/json"].schema.$ref.split("/").pop();
  const [body, setBody] = useState("");
  const [result, setResult] = useState<{ status: number; body: string; replayed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const isTestKey = /^sk_test_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/.test(apiKey.trim());

  async function send() {
    if (!current) return;
    setBusy(true);
    try {
      const path = current.path.replace("{id}", encodeURIComponent(id.trim()));
      const url = `/api/v1${path}${queryString.trim() ? `?${queryString.trim().replace(/^\?/, "")}` : ""}`;
      const headers: Record<string, string> = { Authorization: `Bearer ${apiKey.trim()}` };
      if (current.method === "POST") headers["Content-Type"] = "application/json";
      if (current.method === "POST" && idempotencyKey.trim()) headers["Idempotency-Key"] = idempotencyKey.trim();
      const response = await fetch(url, {
        method: current.method,
        headers,
        credentials: "omit",
        cache: "no-store",
        ...(current.method === "POST" ? { body: body || (schemaName ? JSON.stringify(examples[schemaName] ?? {}) : "{}") } : {}),
      });
      const text = await response.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // not JSON
      }
      setResult({ status: response.status, body: pretty, replayed: response.headers.get("idempotency-replayed") === "true" });
    } catch {
      setResult({ status: 0, body: "The request could not be sent", replayed: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <p className="text-muted-foreground">
        Sends real requests to the sandbox with your TEST key. The key stays in this page&apos;s memory and is cleared when you leave. Live keys are not accepted here.
      </p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <Label htmlFor="console-key">TEST API key</Label>
          <Input id="console-key" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk_test_…" />
          {apiKey && !isTestKey ? <p className="mt-1 text-xs text-destructive">Enter a complete sk_test_ key.</p> : null}
        </div>
        <div>
          <Label htmlFor="console-endpoint">Endpoint</Label>
          <select
            id="console-endpoint"
            className={selectClass}
            value={selected}
            onChange={(event) => {
              setSelected(event.target.value);
              setResult(null);
              setBody("");
            }}
          >
            {operations.map((operation) => (
              <option key={operation.key} value={operation.key}>
                {operation.key} · {operation.operation.summary}
              </option>
            ))}
          </select>
        </div>
        {current?.path.includes("{id}") ? (
          <div>
            <Label htmlFor="console-id">id</Label>
            <Input id="console-id" value={id} onChange={(event) => setId(event.target.value)} placeholder="uuid" />
          </div>
        ) : null}
        {current?.method === "GET" ? (
          <div>
            <Label htmlFor="console-query">Query (optional)</Label>
            <Input id="console-query" value={queryString} onChange={(event) => setQueryString(event.target.value)} placeholder="limit=10&status=ISSUED" />
          </div>
        ) : null}
        {current?.method === "POST" ? (
          <div>
            <Label htmlFor="console-idem">Idempotency-Key (optional)</Label>
            <Input id="console-idem" value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} placeholder="order-1001-create" />
          </div>
        ) : null}
        {current?.method === "POST" && schemaName ? (
          <div className="md:col-span-2">
            <Label htmlFor="console-body">Body</Label>
            <textarea
              id="console-body"
              className={`${textareaClass} min-h-48 font-mono text-xs`}
              value={body || JSON.stringify(examples[schemaName] ?? {}, null, 2)}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
        ) : null}
      </div>
      <Button className="mt-4" disabled={!isTestKey || busy || (current?.path.includes("{id}") && !id.trim())} onClick={() => void send()}>
        Send request
      </Button>
      {result ? (
        <div className="mt-4">
          <p className="text-sm">
            HTTP {result.status}
            {result.replayed ? " · replayed from idempotency store" : ""}
          </p>
          <Code>{result.body}</Code>
        </div>
      ) : null}
    </Card>
  );
}
