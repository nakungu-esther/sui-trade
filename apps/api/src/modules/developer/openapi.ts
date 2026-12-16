import { API_VERSION, apiKeyPermissions, webhookEventDescriptions, webhookEventTypes, WEBHOOK_TOLERANCE_SECONDS } from "@suitrade/shared";
import { env } from "../../config/env";

/**
 * OpenAPI 3.1 description of /api/v1. A test compares its paths with the router, so it cannot
 * describe an endpoint that does not exist or miss one that does.
 */

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const str = (description?: string, extra: Schema = {}): Schema => ({ type: "string", ...(description ? { description } : {}), ...extra });
const nullable = (schema: Schema): Schema => ({ anyOf: [schema, { type: "null" }] });
const decimal = (description: string): Schema => str(description, { pattern: "^\\d+(\\.\\d+)?$", examples: ["150.00"] });
const dateTime = str(undefined, { format: "date-time" });

function ok(schema: Schema, description = "Success"): Schema {
  return {
    description,
    content: {
      "application/json": {
        schema: { type: "object", required: ["success", "data"], properties: { success: { const: true }, data: schema } },
      },
    },
  };
}

function listOf(item: string): Schema {
  return {
    type: "object",
    required: ["object", "items", "page", "limit", "total", "hasMore"],
    properties: {
      object: { const: "list" },
      items: { type: "array", items: ref(item) },
      page: { type: "integer" },
      limit: { type: "integer" },
      total: { type: "integer" },
      hasMore: { type: "boolean" },
    },
  };
}

const errors = (...codes: number[]): Record<string, Schema> =>
  Object.fromEntries(codes.map((code) => [String(code), { $ref: `#/components/responses/Error${code}` }]));

const listParameters = [
  { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  { name: "sort", in: "query", schema: { type: "string", enum: ["createdAt", "-createdAt"], default: "-createdAt" }, description: "createdAt is oldest first; -createdAt newest first." },
  { name: "createdFrom", in: "query", schema: { type: "string", format: "date-time" }, description: "Only records created at or after this instant." },
  { name: "createdTo", in: "query", schema: { type: "string", format: "date-time" }, description: "Only records created at or before this instant." },
];

const idParameter = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const idempotencyParameter = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  schema: { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$" },
  description:
    "Retry-safe writes. The same key with the same body returns the stored response (with Idempotency-Replayed: true) for 24 hours; the same key with a different body is refused with 409 IDEMPOTENCY_CONFLICT.",
};

function operation(input: {
  summary: string;
  description?: string;
  tag: string;
  permission: string;
  parameters?: Schema[];
  body?: string;
  response: Schema;
  status?: number;
  errorCodes: number[];
}): Schema {
  return {
    summary: input.summary,
    ...(input.description ? { description: input.description } : {}),
    tags: [input.tag],
    security: [{ apiKey: [] }],
    "x-required-permission": input.permission,
    ...(input.parameters ? { parameters: input.parameters } : {}),
    ...(input.body ? { requestBody: { required: true, content: { "application/json": { schema: ref(input.body) } } } } : {}),
    responses: { [String(input.status ?? 200)]: ok(input.response), ...errors(...input.errorCodes) },
  };
}

const errorBody: Schema = {
  type: "object",
  required: ["success", "error"],
  properties: {
    success: { const: false },
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: str("Stable machine-readable code, such as API_KEY_REVOKED. See the error catalogue."),
        message: str("Human-readable explanation. May change; do not parse it."),
        details: { description: "Field errors for VALIDATION_ERROR, or extra context." },
        requestId: str("Quote this when contacting support."),
      },
    },
  },
};

export const errorCatalogue: Array<{ status: number; code: string; meaning: string }> = [
  { status: 401, code: "API_KEY_MISSING", meaning: "No Authorization: Bearer header." },
  { status: 401, code: "API_KEY_INVALID", meaning: "The key is malformed or unknown." },
  { status: 401, code: "API_KEY_REVOKED", meaning: "The key was revoked. Revocation is immediate and permanent." },
  { status: 401, code: "API_KEY_EXPIRED", meaning: "The key passed its expiry time." },
  { status: 403, code: "LIVE_KEYS_DISABLED", meaning: "LIVE keys are refused in this release. Use a sk_test_ key." },
  { status: 403, code: "INSUFFICIENT_PERMISSION", meaning: "The key lacks the permission the endpoint requires (details.required)." },
  { status: 404, code: "NOT_FOUND", meaning: "No such record for this key's business, or no such endpoint." },
  { status: 409, code: "IDEMPOTENCY_CONFLICT", meaning: "The Idempotency-Key was already used with a different request body." },
  { status: 409, code: "IDEMPOTENCY_IN_PROGRESS", meaning: "A request with this Idempotency-Key is still being processed." },
  { status: 409, code: "INVOICE_NUMBER_IN_USE", meaning: "The business already has an invoice with this number." },
  { status: 409, code: "INVALID_TRANSITION", meaning: "The invoice cannot move to the requested status (for example issuing a cancelled invoice)." },
  { status: 400, code: "INVALID_IDEMPOTENCY_KEY", meaning: "Idempotency-Key must be 8–128 letters, digits, _ or -." },
  { status: 422, code: "VALIDATION_ERROR", meaning: "The body or query failed validation; details lists each field." },
  { status: 422, code: "UNSUPPORTED_CURRENCY", meaning: "The currency is not enabled or cannot be used here." },
  { status: 422, code: "INVALID_AMOUNT", meaning: "An amount has too many decimals or is out of range." },
  { status: 422, code: "INVALID_EXPIRY", meaning: "expiresAt must be in the future and within one year." },
  { status: 429, code: "RATE_LIMITED", meaning: "Too many requests for the key, the business or the address (details.scope). Honour RateLimit headers." },
  { status: 500, code: "INTERNAL_ERROR", meaning: "Unexpected server error. Safe to retry writes with the same Idempotency-Key." },
];

export function openApiDocument(): Schema {
  const responses = Object.fromEntries(
    [400, 401, 403, 404, 409, 422, 429].map((status) => [
      `Error${status}`,
      {
        description: errorCatalogue.filter((entry) => entry.status === status).map((entry) => `${entry.code}: ${entry.meaning}`).join(" ") || "Error",
        content: { "application/json": { schema: ref("Error") } },
      },
    ]),
  );

  const webhooks = Object.fromEntries(
    webhookEventTypes.map((type) => [
      type,
      {
        post: {
          summary: type,
          description: `${webhookEventDescriptions[type]} Signed with SuiTrade-Signature; see the webhook signature guide.`,
          parameters: [
            { name: "SuiTrade-Event-Id", in: "header", required: true, schema: { type: "string", format: "uuid" } },
            { name: "SuiTrade-Event-Type", in: "header", required: true, schema: { const: type } },
            { name: "SuiTrade-Timestamp", in: "header", required: true, schema: { type: "string", pattern: "^\\d+$" } },
            { name: "SuiTrade-Signature", in: "header", required: true, schema: { type: "string", examples: ["t=1766300000,v1=5f2b…"] } },
          ],
          requestBody: { content: { "application/json": { schema: ref("Event") } } },
          responses: { "200": { description: "Any 2xx within 10 seconds acknowledges the event. Redirects are not followed." } },
        },
      },
    ]),
  );

  return {
    openapi: "3.1.0",
    info: {
      title: "SuiTrade Africa Merchant API",
      version: `v1 (${API_VERSION})`,
      description: [
        "Read and create invoices and payment links, and read payments and settlements, for the business that owns the API key.",
        "",
        "**Sandbox only in this release.** sk_test_ keys work against a separate sandbox business that holds only simulated data. LIVE keys can be created but every request with one is refused with 403 LIVE_KEYS_DISABLED.",
        "",
        "Payments run on the Sui Testnet; nothing here moves real money. Payment links cannot be paid yet (paymentAvailable is always false).",
      ].join("\n"),
    },
    servers: [{ url: `${env.apiUrl}/api/v1` }],
    security: [{ apiKey: [] }],
    tags: [
      { name: "Business" },
      { name: "Invoices" },
      { name: "Payment links" },
      { name: "Payments", description: "Read-only. Payments are created by buyers through the payment flow, never through this API." },
      { name: "Settlements", description: "Read-only. A settlement is the fiat payout for a confirmed payment." },
      { name: "Meta" },
    ],
    paths: {
      "/openapi.json": {
        get: {
          summary: "This document",
          tags: ["Meta"],
          security: [],
          responses: { "200": { description: "OpenAPI 3.1 document", content: { "application/json": { schema: { type: "object" } } } } },
        },
      },
      "/business/profile": {
        get: operation({ summary: "Business profile", tag: "Business", permission: "business:read", response: ref("Business"), errorCodes: [401, 403, 429] }),
      },
      "/invoices": {
        get: operation({
          summary: "List invoices",
          tag: "Invoices",
          permission: "invoices:read",
          parameters: [...listParameters, { name: "status", in: "query", schema: { type: "string", enum: ["DRAFT", "ISSUED", "EXPIRED", "CANCELLED", "PARTIALLY_PAID", "PAID"] } }],
          response: listOf("Invoice"),
          errorCodes: [401, 403, 422, 429],
        }),
        post: operation({
          summary: "Create a draft invoice",
          description: "Totals are calculated by the server from the line items, tax and discount. Amounts are decimal strings in the invoice currency.",
          tag: "Invoices",
          permission: "invoices:write",
          parameters: [idempotencyParameter],
          body: "CreateInvoice",
          response: ref("Invoice"),
          status: 201,
          errorCodes: [400, 401, 403, 409, 422, 429],
        }),
      },
      "/invoices/{id}": {
        get: operation({ summary: "Retrieve an invoice", tag: "Invoices", permission: "invoices:read", parameters: [idParameter], response: ref("Invoice"), errorCodes: [401, 403, 404, 429] }),
      },
      "/invoices/{id}/issue": {
        post: operation({
          summary: "Issue a draft invoice",
          description: "Moves a DRAFT invoice to ISSUED and returns hostedUrl, a fresh link to the public invoice page. The link is only returned here.",
          tag: "Invoices",
          permission: "invoices:write",
          parameters: [idParameter, idempotencyParameter],
          response: ref("Invoice"),
          errorCodes: [400, 401, 403, 404, 409, 429],
        }),
      },
      "/payment-links": {
        get: operation({
          summary: "List payment links",
          tag: "Payment links",
          permission: "payment_links:read",
          parameters: [...listParameters, { name: "status", in: "query", schema: { type: "string", enum: ["ACTIVE", "DISABLED"] } }],
          response: listOf("PaymentLink"),
          errorCodes: [401, 403, 422, 429],
        }),
        post: operation({
          summary: "Create a payment link",
          description: "Records an amount to collect. Links cannot be paid yet: paymentAvailable is false until the payments core is available.",
          tag: "Payment links",
          permission: "payment_links:write",
          parameters: [idempotencyParameter],
          body: "CreatePaymentLink",
          response: ref("PaymentLink"),
          status: 201,
          errorCodes: [400, 401, 403, 409, 422, 429],
        }),
      },
      "/payment-links/{id}": {
        get: operation({ summary: "Retrieve a payment link", tag: "Payment links", permission: "payment_links:read", parameters: [idParameter], response: ref("PaymentLink"), errorCodes: [401, 403, 404, 429] }),
      },
      "/payments": {
        get: operation({
          summary: "List payments",
          tag: "Payments",
          permission: "payments:read",
          parameters: [
            ...listParameters,
            { name: "status", in: "query", schema: { type: "string", enum: ["CREATED", "PENDING", "CONFIRMING", "CONFIRMED", "FAILED", "EXPIRED"] } },
            { name: "invoiceId", in: "query", schema: { type: "string", format: "uuid" } },
          ],
          response: listOf("Payment"),
          errorCodes: [401, 403, 422, 429],
        }),
      },
      "/payments/{id}": {
        get: operation({ summary: "Retrieve a payment", tag: "Payments", permission: "payments:read", parameters: [idParameter], response: ref("Payment"), errorCodes: [401, 403, 404, 429] }),
      },
      "/settlements": {
        get: operation({
          summary: "List settlements",
          tag: "Settlements",
          permission: "settlements:read",
          parameters: [
            ...listParameters,
            { name: "status", in: "query", schema: { type: "string", enum: ["NOT_REQUESTED", "QUOTE_PENDING", "QUOTED", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"] } },
            { name: "paymentId", in: "query", schema: { type: "string", format: "uuid" } },
          ],
          response: listOf("Settlement"),
          errorCodes: [401, 403, 422, 429],
        }),
      },
      "/settlements/{id}": {
        get: operation({ summary: "Retrieve a settlement", tag: "Settlements", permission: "settlements:read", parameters: [idParameter], response: ref("Settlement"), errorCodes: [401, 403, 404, 429] }),
      },
    },
    webhooks,
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "sk_test_<12 characters>_<43 characters>",
          description: `Send the key as Authorization: Bearer sk_test_…. Permissions: ${apiKeyPermissions.join(", ")}.`,
        },
      },
      responses,
      schemas: {
        Error: errorBody,
        Business: {
          type: "object",
          properties: {
            id: str(undefined, { format: "uuid" }),
            object: { const: "business" },
            name: str(),
            tradingName: nullable(str()),
            country: str("ISO 3166-1 alpha-2"),
            businessType: str(),
            industry: nullable(str()),
            website: nullable(str()),
            verificationStatus: str("Sandbox businesses are never verified."),
            sandbox: { type: "boolean" },
            createdAt: dateTime,
          },
        },
        InvoiceLine: {
          type: "object",
          properties: { description: str(), quantity: decimal("Quantity"), unitPrice: decimal("Unit price"), lineTotal: decimal("Calculated by the server") },
        },
        Invoice: {
          type: "object",
          properties: {
            id: str(undefined, { format: "uuid" }),
            object: { const: "invoice" },
            invoiceNumber: str(),
            status: str(undefined, { enum: ["DRAFT", "ISSUED", "EXPIRED", "CANCELLED", "PARTIALLY_PAID", "PAID"] }),
            currency: str("ISO 4217"),
            subtotal: decimal("Sum of line totals"),
            tax: decimal("Tax"),
            discount: decimal("Discount"),
            total: decimal("subtotal + tax − discount"),
            issueDate: str(undefined, { format: "date" }),
            dueDate: str(undefined, { format: "date" }),
            buyer: { type: "object", description: "Buyer email and address are not returned.", properties: { name: str(), company: nullable(str()), country: str() } },
            items: { type: "array", items: ref("InvoiceLine") },
            notes: nullable(str()),
            terms: nullable(str()),
            hostedUrl: str("Only in the issue response."),
            createdAt: dateTime,
            updatedAt: dateTime,
          },
        },
        CreateInvoice: {
          type: "object",
          additionalProperties: false,
          required: ["invoiceNumber", "buyerName", "buyerEmail", "buyerCountry", "issueDate", "dueDate", "currency", "items", "tax", "discount"],
          properties: {
            invoiceNumber: str("Unique per business. Letters, digits and dashes.", { minLength: 2, maxLength: 40, examples: ["INV-1001"] }),
            buyerName: str(undefined, { minLength: 2, maxLength: 160 }),
            buyerEmail: str(undefined, { format: "email" }),
            buyerCompany: str(undefined, { maxLength: 160 }),
            buyerCountry: str("Two-letter country code", { examples: ["KE"] }),
            buyerAddress: str(undefined, { maxLength: 240 }),
            issueDate: str(undefined, { format: "date" }),
            dueDate: str("Not before issueDate", { format: "date" }),
            currency: str("An enabled fiat currency", { examples: ["USD"] }),
            items: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              items: { type: "object", required: ["description", "quantity", "unitPrice"], properties: { description: str(), quantity: decimal("Quantity"), unitPrice: decimal("Unit price") } },
            },
            tax: decimal("Tax amount"),
            discount: decimal("Discount amount"),
            notes: str(undefined, { maxLength: 1000 }),
            terms: str(undefined, { maxLength: 1000 }),
          },
        },
        PaymentLink: {
          type: "object",
          properties: {
            id: str(undefined, { format: "uuid" }),
            object: { const: "payment_link" },
            reference: str(undefined, { examples: ["PL-3F9A1C22B0D4"] }),
            title: str(),
            description: nullable(str()),
            amount: decimal("Amount"),
            currency: str(),
            status: str(undefined, { enum: ["ACTIVE", "DISABLED"] }),
            expiresAt: nullable(dateTime),
            expired: { type: "boolean" },
            paymentAvailable: { const: false, description: "Always false in this release." },
            createdAt: dateTime,
            updatedAt: dateTime,
          },
        },
        CreatePaymentLink: {
          type: "object",
          additionalProperties: false,
          required: ["title", "amount", "currency"],
          properties: {
            title: str(undefined, { minLength: 2, maxLength: 120 }),
            description: str(undefined, { maxLength: 500 }),
            amount: decimal("Greater than zero, at most the currency's decimal places"),
            currency: str("An enabled fiat currency"),
            expiresAt: str("Future, within one year", { format: "date-time" }),
          },
        },
        Payment: {
          type: "object",
          properties: {
            id: str(undefined, { format: "uuid" }),
            object: { const: "payment" },
            reference: str(),
            status: str(undefined, { enum: ["CREATED", "PENDING", "CONFIRMING", "CONFIRMED", "FAILED", "EXPIRED"] }),
            invoiceId: str(undefined, { format: "uuid" }),
            amount: decimal("Amount in the asset"),
            asset: { type: "object", properties: { symbol: nullable(str()), coinType: str(), decimals: { type: "integer" } } },
            network: str(undefined, { examples: ["testnet"] }),
            transaction: nullable({
              type: "object",
              description: "Present once the backend verified the transaction on chain.",
              properties: { digest: str(), checkpoint: nullable(str()), executionStatus: str(), verifiedAt: dateTime },
            }),
            createdAt: dateTime,
            confirmedAt: nullable(dateTime),
          },
        },
        Settlement: {
          type: "object",
          properties: {
            id: str(undefined, { format: "uuid" }),
            object: { const: "settlement" },
            paymentId: str(undefined, { format: "uuid" }),
            status: str(undefined, { enum: ["NOT_REQUESTED", "QUOTE_PENDING", "QUOTED", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"] }),
            source: { type: "object", properties: { asset: str("Coin type"), amount: decimal("Amount being settled, after completed refunds") } },
            payout: {
              type: "object",
              properties: {
                currency: nullable(str()),
                estimatedAmount: nullable(decimal("Before fees")),
                providerFee: nullable(decimal("Fee")),
                expectedAmount: nullable(decimal("After fees")),
                netAmount: nullable(decimal("Reported by the payout provider")),
              },
            },
            simulated: { type: "boolean", description: "True when a development mock produced it. No money moved." },
            createdAt: dateTime,
            updatedAt: dateTime,
            completedAt: nullable(dateTime),
          },
        },
        Event: {
          type: "object",
          required: ["id", "object", "type", "apiVersion", "createdAt", "livemode", "simulated", "data"],
          properties: {
            id: str("Same as the SuiTrade-Event-Id header. Use it to ignore repeats.", { format: "uuid" }),
            object: { const: "event" },
            type: str(undefined, { enum: [...webhookEventTypes, "webhook.test"] }),
            apiVersion: str(undefined, { examples: [API_VERSION] }),
            createdAt: dateTime,
            livemode: { type: "boolean" },
            simulated: { type: "boolean", description: "True for sandbox simulator and test events." },
            data: { type: "object", properties: { object: { description: "The record, in the same shape the API returns (Invoice, Payment, Settlement, PaymentLink, …)." } } },
          },
        },
      },
    },
    "x-webhook-signature": {
      header: "SuiTrade-Signature",
      format: "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>[,v1=…]",
      toleranceSeconds: WEBHOOK_TOLERANCE_SECONDS,
    },
    "x-error-codes": errorCatalogue,
  };
}
