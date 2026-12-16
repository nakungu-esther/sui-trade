import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { decryptSecret } from "../../lib/webhooks/secret-box";
import { signatureHeader } from "../../lib/webhooks/signing";
import { assertAllowedWebhookUrl, BlockedTargetError, guardedLookup } from "../../lib/webhooks/url-guard";

/**
 * Webhook delivery.
 *
 * A delivery is claimed by moving it to DELIVERING in a conditional update, so two workers never
 * send the same attempt. A 2xx answer within the timeout is DELIVERED. Anything else (other status
 * codes, redirects, timeouts, refused or blocked addresses) is FAILED with an exponential backoff,
 * and after WEBHOOK_MAX_ATTEMPTS the delivery is EXHAUSTED: the dead-letter state, kept for history
 * and manual retry. Deliveries run after the business action has committed and never block it.
 */

const RESPONSE_READ_LIMIT = 4096;
const SUMMARY_LIMIT = 500;
const MAX_BACKOFF_SECONDS = 6 * 60 * 60;
const SWEEP_BATCH = 50;

export type AttemptResult = {
  ok: boolean;
  status: number | null;
  bodySummary: string | null;
  error: string | null;
  durationMs: number;
};

/** Delay before attempt n+1, after n failed attempts: base, 2×base, 4×base… capped at six hours, plus up to 10 % jitter. */
export function retryDelaySeconds(failedAttempts: number, baseSeconds = env.webhooks.retryBaseSeconds, random = Math.random): number {
  const exponential = Math.min(MAX_BACKOFF_SECONDS, baseSeconds * 2 ** Math.max(0, failedAttempts - 1));
  return Math.round(exponential * (1 + random() * 0.1));
}

function clean(text: string, max: number): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : char;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, max);
}

/** One HTTP POST. Never follows redirects; resolves every DNS answer through the SSRF guard. */
export function postWebhook(rawUrl: string, body: string, headers: Record<string, string>, timeoutMs = env.webhooks.timeoutMs): Promise<AttemptResult> {
  const started = Date.now();
  const done = (partial: Omit<AttemptResult, "durationMs">): AttemptResult => ({ ...partial, durationMs: Date.now() - started });
  let url: URL;
  try {
    url = assertAllowedWebhookUrl(rawUrl);
  } catch (error) {
    return Promise.resolve(done({ ok: false, status: null, bodySummary: null, error: error instanceof Error ? error.message : "Blocked URL" }));
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: AttemptResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": Buffer.byteLength(body).toString() },
        lookup: guardedLookup as never,
        agent: false,
      },
      (res: IncomingMessage) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          if (size < RESPONSE_READ_LIMIT) {
            chunks.push(chunk);
            size += chunk.length;
          }
          if (size >= RESPONSE_READ_LIMIT) res.destroy();
        });
        const complete = () => {
          const status = res.statusCode ?? 0;
          const summary = clean(Buffer.concat(chunks).toString("utf8"), SUMMARY_LIMIT) || null;
          if (status >= 200 && status < 300) finish(done({ ok: true, status, bodySummary: summary, error: null }));
          else if (status >= 300 && status < 400) finish(done({ ok: false, status, bodySummary: summary, error: "Redirects are not followed" }));
          else finish(done({ ok: false, status, bodySummary: summary, error: `HTTP ${status}` }));
        };
        res.on("end", complete);
        res.on("close", complete);
        res.on("error", complete);
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(done({ ok: false, status: null, bodySummary: null, error: `No response within ${timeoutMs} ms` }));
    }, timeoutMs);
    req.on("error", (error: Error) => {
      const message = error instanceof BlockedTargetError ? error.message : clean(`${(error as NodeJS.ErrnoException).code ?? "ERROR"}: ${error.message}`, 200);
      finish(done({ ok: false, status: null, bodySummary: null, error: message }));
    });
    req.end(body);
  });
}

function activeSecrets(endpoint: { signingSecretEncrypted: string; previousSecretEncrypted: string | null; previousSecretExpiresAt: Date | null }, now: Date): string[] {
  const secrets = [decryptSecret(endpoint.signingSecretEncrypted)];
  if (endpoint.previousSecretEncrypted && endpoint.previousSecretExpiresAt && endpoint.previousSecretExpiresAt > now) {
    secrets.push(decryptSecret(endpoint.previousSecretEncrypted));
  }
  return secrets;
}

/**
 * Makes one attempt for a delivery that is due (or any FAILED/PENDING one when `force`).
 * Returns the resulting status, or null when the delivery was not claimable.
 */
export async function attemptDelivery(deliveryId: string, options: { force?: boolean } = {}): Promise<{ status: string; result: AttemptResult } | null> {
  const now = new Date();
  const claimed = await prisma.webhookDelivery.updateMany({
    where: {
      id: deliveryId,
      deliveryStatus: { in: ["PENDING", "FAILED"] },
      ...(options.force ? {} : { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] }),
    },
    data: { deliveryStatus: "DELIVERING", lastAttemptAt: now, attemptCount: { increment: 1 } },
  });
  if (claimed.count === 0) return null;

  const delivery = await prisma.webhookDelivery.findUniqueOrThrow({
    where: { id: deliveryId },
    include: { event: true, endpoint: true },
  });
  const { endpoint, event } = delivery;

  let result: AttemptResult;
  if (endpoint.status !== "ACTIVE") {
    result = { ok: false, status: null, bodySummary: null, error: "The endpoint is disabled", durationMs: 0 };
  } else {
    const body = JSON.stringify(event.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    let signature: string;
    try {
      signature = signatureHeader(activeSecrets(endpoint, now), timestamp, body);
    } catch (error) {
      logger.error({ err: error, endpointId: endpoint.id }, "Webhook signing secret could not be decrypted");
      result = { ok: false, status: null, bodySummary: null, error: "The signing secret could not be read; rotate the endpoint secret", durationMs: 0 };
      return finishAttempt(delivery, result);
    }
    result = await postWebhook(endpoint.url, body, {
      "Content-Type": "application/json",
      "User-Agent": "SuiTrade-Webhooks/1.0",
      "SuiTrade-Event-Id": event.id,
      "SuiTrade-Event-Type": event.eventType,
      "SuiTrade-Timestamp": String(timestamp),
      "SuiTrade-Signature": signature,
      "SuiTrade-Delivery-Id": delivery.id,
      "SuiTrade-Attempt": String(delivery.attemptCount),
    });
  }
  return finishAttempt(delivery, result);
}

async function finishAttempt(
  delivery: { id: string; attemptCount: number; endpointId: string },
  result: AttemptResult,
): Promise<{ status: string; result: AttemptResult }> {
  const now = new Date();
  const exhausted = !result.ok && delivery.attemptCount >= env.webhooks.maxAttempts;
  const status = result.ok ? "DELIVERED" : exhausted ? "EXHAUSTED" : "FAILED";
  await prisma.$transaction([
    prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        deliveryStatus: status,
        responseStatus: result.status,
        responseBodySummary: result.bodySummary,
        lastError: result.error?.slice(0, 300) ?? null,
        nextRetryAt: status === "FAILED" ? new Date(now.getTime() + retryDelaySeconds(delivery.attemptCount) * 1000) : null,
      },
    }),
    result.ok
      ? prisma.webhookEndpoint.update({ where: { id: delivery.endpointId }, data: { consecutiveFailures: 0, lastSuccessAt: now } })
      : prisma.webhookEndpoint.update({ where: { id: delivery.endpointId }, data: { consecutiveFailures: { increment: 1 }, lastFailureAt: now } }),
  ]);
  if (!result.ok) {
    logger.info({ deliveryId: delivery.id, attempt: delivery.attemptCount, status, responseStatus: result.status }, "Webhook delivery attempt failed");
  }
  return { status, result };
}

const inFlight = new Set<Promise<unknown>>();

/** First attempts right after an event is recorded. Failures are left to the sweep. */
export function deliverInBackground(deliveryIds: string[]): void {
  for (const id of deliveryIds) {
    const promise: Promise<unknown> = attemptDelivery(id)
      .catch((error: unknown) => logger.error({ err: error, deliveryId: id }, "Webhook delivery failed"))
      .finally(() => inFlight.delete(promise));
    inFlight.add(promise);
  }
}

export async function drainDeliveries(): Promise<void> {
  while (inFlight.size > 0) await Promise.all([...inFlight]);
}

/**
 * Scheduled task: puts back attempts that were interrupted (a process stopped mid-request), then
 * makes the attempts that are due.
 */
export async function runWebhookDeliverySweep(): Promise<{ recovered: number; attempted: number; delivered: number }> {
  const staleBefore = new Date(Date.now() - env.webhooks.timeoutMs - 60_000);
  const recovered = await prisma.webhookDelivery.updateMany({
    where: { deliveryStatus: "DELIVERING", lastAttemptAt: { lt: staleBefore } },
    data: { deliveryStatus: "FAILED", lastError: "The attempt was interrupted", nextRetryAt: new Date() },
  });
  const due = await prisma.webhookDelivery.findMany({
    where: { deliveryStatus: { in: ["PENDING", "FAILED"] }, nextRetryAt: { lte: new Date() } },
    orderBy: { nextRetryAt: "asc" },
    take: SWEEP_BATCH,
    select: { id: true },
  });
  let delivered = 0;
  for (const { id } of due) {
    const outcome = await attemptDelivery(id);
    if (outcome?.status === "DELIVERED") delivered += 1;
  }
  return { recovered: recovered.count, attempted: due.length, delivered };
}
