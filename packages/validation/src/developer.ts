import { apiKeyEnvironments, apiKeyPermissions, sandboxScenarios, webhookDeliveryStatuses, webhookEventTypes } from "@suitrade/shared";
import { z } from "zod";
import { updateInvoiceSchema } from "./invoice";

const moneySchema = z.string().trim().regex(/^\d{1,18}(?:\.\d{1,18})?$/, { error: "Enter an amount using digits only" });
const page = z.coerce.number().int().min(1).max(10_000).default(1);

// ---------------------------------------------------------------- dashboard: keys

export const createApiKeySchema = z.strictObject({
  environment: z.enum(apiKeyEnvironments),
  name: z.string().trim().min(2).max(80),
  permissions: z
    .array(z.enum(apiKeyPermissions))
    .min(1, { error: "Choose at least one permission" })
    .max(apiKeyPermissions.length)
    .refine((list) => new Set(list).size === list.length, { error: "Permissions must not repeat" }),
  /** Days until the key stops working. Omit for a key that does not expire. */
  expiresInDays: z.coerce.number().int().min(1).max(730).optional(),
});

export const revokeApiKeySchema = z.strictObject({
  reason: z.string().trim().min(3).max(300),
});

export const rotateApiKeySchema = z.strictObject({
  /** Minutes the old key keeps working after rotation, so callers can switch. 0 revokes it now. */
  overlapMinutes: z.coerce.number().int().min(0).max(1440).default(0),
});

export const developerEnvironmentQuerySchema = z.object({
  environment: z.enum(apiKeyEnvironments).default("TEST"),
});

// ---------------------------------------------------------------- dashboard: webhooks

const webhookUrl = z.string().trim().min(10).max(2048).url({ error: "Enter a full URL, such as https://example.com/webhooks" });
const subscribedEvents = z
  .array(z.enum(webhookEventTypes))
  .min(1, { error: "Choose at least one event" })
  .max(webhookEventTypes.length)
  .refine((list) => new Set(list).size === list.length, { error: "Events must not repeat" });

export const createWebhookEndpointSchema = z.strictObject({
  environment: z.enum(apiKeyEnvironments),
  url: webhookUrl,
  description: z.string().trim().max(200).optional().transform((value) => value || undefined),
  events: subscribedEvents,
});

export const updateWebhookEndpointSchema = z
  .strictObject({
    url: webhookUrl.optional(),
    description: z.string().trim().max(200).nullable().optional(),
    events: subscribedEvents.optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { error: "Change at least one field" });

export const webhookDeliveryQuerySchema = z.object({
  status: z.enum(webhookDeliveryStatuses).optional(),
  endpointId: z.uuid().optional(),
  page,
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const sandboxSimulationSchema = z.strictObject({
  scenario: z.enum(sandboxScenarios),
  invoiceId: z.uuid(),
});

export const apiUsageQuerySchema = z.object({
  hours: z.coerce.number().int().min(1).max(720).default(24),
});

// ---------------------------------------------------------------- public API v1

const isoInstant = z.iso.datetime({ offset: true });

const listBase = z.object({
  page,
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(["createdAt", "-createdAt"]).default("-createdAt"),
  createdFrom: isoInstant.optional(),
  createdTo: isoInstant.optional(),
});

export const v1InvoiceListQuerySchema = listBase.extend({
  status: z.enum(["DRAFT", "ISSUED", "EXPIRED", "CANCELLED", "PARTIALLY_PAID", "PAID"]).optional(),
});

export const v1PaymentListQuerySchema = listBase.extend({
  status: z.enum(["CREATED", "PENDING", "CONFIRMING", "CONFIRMED", "FAILED", "EXPIRED"]).optional(),
  invoiceId: z.uuid().optional(),
});

export const v1SettlementListQuerySchema = listBase.extend({
  status: z.enum(["NOT_REQUESTED", "QUOTE_PENDING", "QUOTED", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"]).optional(),
  paymentId: z.uuid().optional(),
});

export const v1PaymentLinkListQuerySchema = listBase.extend({
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
});

/** Same fields and rules as the dashboard invoice form; the business comes from the API key. */
export const v1CreateInvoiceSchema = updateInvoiceSchema;

export const createPaymentLinkSchema = z.strictObject({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional().transform((value) => value || undefined),
  amount: moneySchema,
  // Format only. The API checks the code against the currency registry (enabled, FIAT).
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, { error: "Use a three-letter currency code" }),
  expiresAt: isoInstant.optional(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
export type CreateWebhookEndpointInput = z.infer<typeof createWebhookEndpointSchema>;
export type UpdateWebhookEndpointInput = z.infer<typeof updateWebhookEndpointSchema>;
export type WebhookDeliveryQuery = z.infer<typeof webhookDeliveryQuerySchema>;
export type V1InvoiceListQuery = z.infer<typeof v1InvoiceListQuerySchema>;
export type V1PaymentListQuery = z.infer<typeof v1PaymentListQuerySchema>;
export type V1SettlementListQuery = z.infer<typeof v1SettlementListQuerySchema>;
export type V1PaymentLinkListQuery = z.infer<typeof v1PaymentLinkListQuerySchema>;
export type CreatePaymentLinkInput = z.infer<typeof createPaymentLinkSchema>;
