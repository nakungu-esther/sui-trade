/**
 * Merchant API and webhook vocabulary shared by the API and the web app.
 *
 * TEST keys and endpoints belong to a business's sandbox twin and only ever see simulated data.
 * LIVE keys can be created but are refused on every request in this release.
 */

export const apiKeyEnvironments = ["TEST", "LIVE"] as const;
export type ApiKeyEnvironment = (typeof apiKeyEnvironments)[number];

export const apiKeyPermissions = [
  "business:read",
  "invoices:read",
  "invoices:write",
  "payment_links:read",
  "payment_links:write",
  "payments:read",
  "settlements:read",
] as const;
export type ApiKeyPermission = (typeof apiKeyPermissions)[number];

export const apiKeyPermissionLabels: Record<ApiKeyPermission, string> = {
  "business:read": "Read the business profile",
  "invoices:read": "Read invoices",
  "invoices:write": "Create invoices",
  "payment_links:read": "Read payment links",
  "payment_links:write": "Create payment links",
  "payments:read": "Read payments",
  "settlements:read": "Read settlements",
};

export const webhookEventTypes = [
  "invoice.created",
  "invoice.issued",
  "invoice.paid",
  "payment.pending",
  "payment.confirmed",
  "payment.failed",
  "payment_link.created",
  "settlement.quoted",
  "settlement.processing",
  "settlement.completed",
  "settlement.failed",
  "dispute.opened",
  "refund.completed",
] as const;
export type WebhookEventType = (typeof webhookEventTypes)[number];

export const webhookEventDescriptions: Record<WebhookEventType, string> = {
  "invoice.created": "An invoice was created (as a draft).",
  "invoice.issued": "An invoice was issued to the buyer.",
  "invoice.paid": "An invoice was paid in full by a payment verified on chain.",
  "payment.pending": "A payment transaction was reported and is waiting for on-chain verification.",
  "payment.confirmed": "The backend verified a payment on chain. Never sent for a browser's claim alone.",
  "payment.failed": "A payment could not be verified or failed on chain.",
  "payment_link.created": "A payment link was created.",
  "settlement.quoted": "A fiat payout was quoted for a confirmed payment.",
  "settlement.processing": "A quoted payout was sent to the payout provider.",
  "settlement.completed": "The payout provider confirmed the fiat payout.",
  "settlement.failed": "The payout provider reported the payout as failed.",
  "dispute.opened": "A merchant opened a dispute about a payment.",
  "refund.completed": "A refund transaction was verified on chain.",
};

export const webhookDeliveryStatuses = ["PENDING", "DELIVERING", "DELIVERED", "FAILED", "EXHAUSTED"] as const;
export type WebhookDeliveryStatus = (typeof webhookDeliveryStatuses)[number];

export const webhookEndpointStatuses = ["ACTIVE", "DISABLED"] as const;
export type WebhookEndpointStatus = (typeof webhookEndpointStatuses)[number];

/**
 * Sandbox scenarios. Each emits one SIMULATED event about a sandbox invoice. They do not create
 * payment or settlement records and do not change the invoice: there is no payments core yet, and a
 * simulated payout must never look like a real one. settlement.completed is deliberately absent.
 */
export const sandboxScenarios = [
  "invoice.paid",
  "payment.pending",
  "payment.confirmed",
  "payment.failed",
  "settlement.quoted",
  "settlement.processing",
  "settlement.failed",
] as const;
export type SandboxScenario = (typeof sandboxScenarios)[number];

export const API_VERSION = "2026-12-21";
export const WEBHOOK_TOLERANCE_SECONDS = 300;
