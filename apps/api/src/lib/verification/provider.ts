import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env";

/**
 * Business verification (KYB) provider abstraction.
 *
 * No real provider is integrated. "none" means verification is a manual review by a platform
 * administrator. The mock exists for development and automated tests only: env.ts refuses it
 * outside APP_ENV=development, and every session it creates is stored with simulated=true.
 * A provider result never approves a business by itself. It is evidence for the reviewer.
 */

export type ProviderSessionStatus = "CREATED" | "PENDING" | "COMPLETED_CLEAR" | "COMPLETED_REVIEW" | "FAILED";

export type ProviderSubject = {
  businessId: string;
  legalName: string;
  country: string;
  registrationNumber: string | null;
};

export type ProviderWebhookResult = {
  eventId: string;
  externalReference: string;
  status: ProviderSessionStatus;
  resultSummary: string | null;
};

export interface BusinessVerificationProvider {
  readonly name: string;
  /** True when results are simulated. Simulated results must never be shown as real verification. */
  readonly simulated: boolean;
  createVerificationSession(subject: ProviderSubject): Promise<{ externalReference: string; status: ProviderSessionStatus }>;
  submitVerification(externalReference: string): Promise<{ status: ProviderSessionStatus }>;
  getVerificationStatus(externalReference: string): Promise<{ status: ProviderSessionStatus; resultSummary: string | null }>;
  /** Authenticates and parses a webhook. Throws WebhookRejected for anything it cannot trust. */
  processVerificationWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ProviderWebhookResult;
}

export class WebhookRejected extends Error {}

const SIGNATURE_TOLERANCE_SECONDS = 300;
const STATUSES: readonly ProviderSessionStatus[] = ["CREATED", "PENDING", "COMPLETED_CLEAR", "COMPLETED_REVIEW", "FAILED"];

/** Signature header format: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. */
export function signWebhook(rawBody: Buffer | string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

export function verifyWebhookSignature(rawBody: Buffer, header: string | undefined, secret: string, now = Date.now()): void {
  if (!header) throw new WebhookRejected("missing signature");
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const index = part.indexOf("=");
      return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
    }),
  );
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? "")) throw new WebhookRejected("malformed signature");
  if (Math.abs(now / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) throw new WebhookRejected("stale signature");
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  const given = Buffer.from(parts.v1 as string, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookRejected("bad signature");
}

/** Development and test double. Its results are labelled simulated everywhere they are stored or shown. */
export class MockVerificationProvider implements BusinessVerificationProvider {
  readonly name = "mock";
  readonly simulated = true;

  constructor(private readonly secret: string | undefined) {}

  async createVerificationSession(): Promise<{ externalReference: string; status: ProviderSessionStatus }> {
    return { externalReference: `mock_${randomUUID()}`, status: "CREATED" };
  }

  async submitVerification(): Promise<{ status: ProviderSessionStatus }> {
    return { status: "PENDING" };
  }

  /** The mock never decides by itself; results arrive only through a signed webhook. */
  async getVerificationStatus(): Promise<{ status: ProviderSessionStatus; resultSummary: string | null }> {
    return { status: "PENDING", resultSummary: null };
  }

  processVerificationWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): ProviderWebhookResult {
    if (!this.secret) throw new WebhookRejected("webhook secret not configured");
    verifyWebhookSignature(rawBody, headers["x-suitrade-signature"], this.secret);
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new WebhookRejected("malformed body");
    }
    const record = body as Record<string, unknown>;
    const eventId = typeof record.eventId === "string" ? record.eventId : "";
    const externalReference = typeof record.reference === "string" ? record.reference : "";
    const status = record.status as ProviderSessionStatus;
    if (!/^[A-Za-z0-9_-]{6,100}$/.test(eventId) || !/^[A-Za-z0-9_-]{6,120}$/.test(externalReference) || !STATUSES.includes(status)) {
      throw new WebhookRejected("malformed body");
    }
    const summary = typeof record.summary === "string" ? record.summary.slice(0, 500) : null;
    return { eventId, externalReference, status, resultSummary: summary };
  }
}

let override: BusinessVerificationProvider | null | undefined;

/** The configured provider, or null when verification is manual review only. */
export function verificationProvider(): BusinessVerificationProvider | null {
  if (override !== undefined) return override;
  if (env.verificationProvider === "mock") return new MockVerificationProvider(env.verificationWebhookSecret);
  return null;
}

/** Tests only. Pass undefined to return to configuration. */
export function setVerificationProvider(next: BusinessVerificationProvider | null | undefined): void {
  override = next;
}
