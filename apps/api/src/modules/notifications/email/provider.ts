import { env } from "../../../config/env";
import { logger } from "../../../lib/logger";

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Sent to the provider so a retried request is not delivered twice. */
  idempotencyKey: string;
};

export type EmailSendResult =
  | { outcome: "sent"; providerReference: string | null }
  /** Nothing was sent, for example when no provider is configured. Never reported as sent. */
  | { outcome: "not_sent"; reason: string };

/**
 * Raised by a provider. transient errors (timeouts, 429, 5xx) are retried with backoff.
 * Permanent errors (bad address, rejected credentials) fail the delivery at once.
 */
export class EmailProviderError extends Error {
  readonly transient: boolean;

  constructor(message: string, transient: boolean) {
    super(message);
    this.name = "EmailProviderError";
    this.transient = transient;
  }
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

/**
 * Used when no provider is configured. It logs the subject and a masked recipient so developers can see
 * the flow, and reports not_sent so the delivery row is SKIPPED rather than SENT.
 */
export class LogEmailProvider implements EmailProvider {
  readonly name = "log";

  async send(message: EmailMessage): Promise<EmailSendResult> {
    logger.info(
      { to: maskEmail(message.to), subject: message.subject, idempotencyKey: message.idempotencyKey },
      "Email not sent: no email provider is configured. Logged for development only.",
    );
    return { outcome: "not_sent", reason: "No email provider is configured. The message was logged, not sent." };
  }
}

/** Resend HTTP API. Credentials come from RESEND_API_KEY and are never logged. */
export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";

  constructor(
    private readonly config: { apiKey: string; apiUrl: string; from: string; timeoutMs?: number },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.apiUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": message.idempotencyKey,
        },
        body: JSON.stringify({
          from: this.config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 10_000),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.name : "network error";
      throw new EmailProviderError(`Email provider request failed: ${reason}`, true);
    }
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
      return { outcome: "sent", providerReference: typeof body?.id === "string" ? body.id : null };
    }
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new EmailProviderError(`Email provider returned HTTP ${response.status}`, transient);
  }
}

export function maskEmail(address: string): string {
  const at = address.indexOf("@");
  if (at <= 0) return "***";
  return `${address.slice(0, 1)}***${address.slice(at)}`;
}

let override: EmailProvider | null = null;
let configured: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  if (override) return override;
  if (!configured) {
    if (env.email.provider === "resend" && env.email.resendApiKey) {
      configured = new ResendEmailProvider({
        apiKey: env.email.resendApiKey,
        apiUrl: env.email.resendApiUrl,
        from: env.email.from,
      });
    } else {
      configured = new LogEmailProvider();
    }
  }
  return configured;
}

/** Tests replace the provider. Pass null to restore the configured one. */
export function setEmailProvider(provider: EmailProvider | null): void {
  override = provider;
}
