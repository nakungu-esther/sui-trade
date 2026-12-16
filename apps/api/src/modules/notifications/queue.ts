import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";

export const EMAIL_QUEUE = "notification-email";
export const SCHEDULER_QUEUE = "notification-scheduler";

export type EmailJobData = { deliveryId: string };

/** BullMQ needs its own connections; blocking commands cannot share the app's fail-fast client. */
export function bullConnection(options: { producer?: boolean } = {}): Redis {
  if (!env.redisUrl) throw new Error("REDIS_URL is not configured");
  return new Redis(env.redisUrl, {
    maxRetriesPerRequest: null,
    // Producers fail fast so a Redis outage never stalls a request. Workers wait for Redis to return.
    enableOfflineQueue: !options.producer,
    connectTimeout: 2_000,
  });
}

let emailQueue: Queue<EmailJobData> | null = null;

export function getEmailQueue(): Queue<EmailJobData> | null {
  if (!env.redisUrl) return null;
  if (!emailQueue) {
    emailQueue = new Queue<EmailJobData>(EMAIL_QUEUE, {
      connection: bullConnection({ producer: true }),
      prefix: env.notifications.queuePrefix,
    });
    emailQueue.on("error", (error: unknown) => logger.warn({ err: error }, "Email queue error"));
  }
  return emailQueue;
}

export function emailJobOptions(deliveryId: string, overrides: { attempts?: number; backoffMs?: number } = {}) {
  return {
    // One job per delivery. Adding the same delivery twice is ignored by BullMQ.
    jobId: deliveryId,
    attempts: overrides.attempts ?? env.email.maxAttempts,
    backoff: { type: "exponential" as const, delay: overrides.backoffMs ?? env.email.retryBaseMs },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 5000 },
  };
}

/**
 * Hands deliveries to BullMQ. Never throws: the rows are already QUEUED in PostgreSQL, so if Redis is
 * missing or down the delivery sweeper still sends them. Email never blocks the caller's transaction.
 */
export async function enqueueEmailDeliveries(deliveryIds: string[]): Promise<void> {
  if (deliveryIds.length === 0) return;
  const queue = getEmailQueue();
  if (!queue) return;
  try {
    await queue.addBulk(deliveryIds.map((deliveryId) => ({ name: "send", data: { deliveryId }, opts: emailJobOptions(deliveryId) })));
  } catch (error) {
    logger.warn({ err: error, count: deliveryIds.length }, "Could not enqueue email deliveries; the sweeper will retry them");
  }
}

export async function closeEmailQueue(): Promise<void> {
  if (!emailQueue) return;
  const queue = emailQueue;
  emailQueue = null;
  await queue.close().catch(() => undefined);
}
