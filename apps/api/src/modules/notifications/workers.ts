import { Queue, Worker, type Job } from "bullmq";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { processNotificationQueue, sendEmail, type DeliveryOutcome } from "./delivery";
import { bullConnection, closeEmailQueue, EMAIL_QUEUE, SCHEDULER_QUEUE, type EmailJobData } from "./queue";
import { runRefundVerificationSweep } from "../disputes/refund.service";
import { runRiskReviewSweep } from "../risk/case.service";
import { runWebhookDeliverySweep } from "../developer/webhook-delivery";
import { runInvoiceReminders, runPaymentIntentReminders } from "./reminders";

/** With Redis, the sweeper only takes rows that have waited this long past their retry time. */
const STALE_DELIVERY_MS = 10 * 60 * 1000;

let workers: Worker[] = [];
let schedulerQueue: Queue | null = null;
let timers: NodeJS.Timeout[] = [];

export class TransientDeliveryError extends Error {
  constructor(deliveryId: string) {
    super(`Email delivery ${deliveryId} failed with a transient error and will be retried`);
    this.name = "TransientDeliveryError";
  }
}

/** BullMQ processor. Throwing makes BullMQ retry with exponential backoff; returning ends the job. */
export function emailProcessor(options: { maxAttempts?: number; retryBaseMs?: number } = {}) {
  return async (job: Job<EmailJobData>): Promise<DeliveryOutcome> => {
    const outcome = await sendEmail(job.data.deliveryId, { respectSchedule: false, ...options });
    if (outcome === "retry") throw new TransientDeliveryError(job.data.deliveryId);
    return outcome;
  };
}

export function createEmailWorker(options: { prefix?: string; maxAttempts?: number; retryBaseMs?: number } = {}): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(EMAIL_QUEUE, emailProcessor(options), {
    connection: bullConnection(),
    prefix: options.prefix ?? env.notifications.queuePrefix,
    concurrency: 5,
  });
  worker.on("failed", (job, error) => {
    logger.warn({ jobId: job?.id, attemptsMade: job?.attemptsMade, reason: error.message }, "Email job attempt failed");
  });
  worker.on("error", (error) => logger.warn({ err: error }, "Email worker error"));
  return worker;
}

export type ScheduledTask = "invoice-reminders" | "payment-intent-reminders" | "delivery-sweep" | "risk-review-sweep" | "refund-verification-sweep" | "webhook-delivery";

export async function runScheduledTask(task: ScheduledTask, staleAfterMs = 0): Promise<unknown> {
  switch (task) {
    case "invoice-reminders":
      return runInvoiceReminders();
    case "payment-intent-reminders":
      return runPaymentIntentReminders();
    case "delivery-sweep":
      return processNotificationQueue({ staleAfterMs });
    case "risk-review-sweep":
      return runRiskReviewSweep();
    case "refund-verification-sweep":
      return runRefundVerificationSweep();
    case "webhook-delivery":
      return runWebhookDeliverySweep();
  }
}

async function startBullWorkers(): Promise<void> {
  const prefix = env.notifications.queuePrefix;
  schedulerQueue = new Queue(SCHEDULER_QUEUE, { connection: bullConnection(), prefix });
  // upsertJobScheduler is idempotent: every API or worker instance can call it, and only one job runs per tick.
  await schedulerQueue.upsertJobScheduler(
    "invoice-reminders",
    { pattern: env.notifications.invoiceReminderCron, tz: "UTC" },
    { name: "invoice-reminders" },
  );
  await schedulerQueue.upsertJobScheduler(
    "payment-intent-reminders",
    { pattern: env.notifications.paymentIntentReminderCron, tz: "UTC" },
    { name: "payment-intent-reminders" },
  );
  await schedulerQueue.upsertJobScheduler("delivery-sweep", { every: 5 * 60 * 1000 }, { name: "delivery-sweep" });
  await schedulerQueue.upsertJobScheduler("risk-review-sweep", { every: 60 * 60 * 1000 }, { name: "risk-review-sweep" });
  await schedulerQueue.upsertJobScheduler("refund-verification-sweep", { every: 5 * 60 * 1000 }, { name: "refund-verification-sweep" });
  await schedulerQueue.upsertJobScheduler("webhook-delivery", { every: 30 * 1000 }, { name: "webhook-delivery" });

  const scheduler = new Worker(
    SCHEDULER_QUEUE,
    async (job) => runScheduledTask(job.name as ScheduledTask, STALE_DELIVERY_MS),
    { connection: bullConnection(), prefix, concurrency: 1 },
  );
  scheduler.on("failed", (job, error) => logger.error({ job: job?.name, reason: error.message }, "Scheduled notification job failed"));
  scheduler.on("error", (error) => logger.warn({ err: error }, "Scheduler worker error"));
  workers = [createEmailWorker(), scheduler];
  logger.info({ prefix }, "Notification workers started with BullMQ");
}

function startInlineTimers(): void {
  logger.warn("REDIS_URL is not set. Notification jobs run on in-process timers. Use Redis when running more than one instance.");
  const every = (task: ScheduledTask, ms: number) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await runScheduledTask(task);
      } catch (error) {
        logger.error({ err: error, task }, "Inline notification task failed");
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void tick(), ms);
    timer.unref();
    timers.push(timer);
    void tick();
  };
  every("delivery-sweep", 30 * 1000);
  every("payment-intent-reminders", 15 * 60 * 1000);
  every("invoice-reminders", 60 * 60 * 1000);
  every("risk-review-sweep", 60 * 60 * 1000);
  every("refund-verification-sweep", 5 * 60 * 1000);
  every("webhook-delivery", 30 * 1000);
}

/** Starts email delivery and reminder jobs. NOTIFICATION_WORKERS=off leaves them to `pnpm worker`. */
export async function startNotificationWorkers(options: { force?: boolean } = {}): Promise<void> {
  if (!options.force && env.notifications.workers === "off") {
    logger.info("Notification workers are off in this process");
    return;
  }
  if (env.redisUrl) {
    await startBullWorkers();
  } else {
    startInlineTimers();
  }
}

export async function stopNotificationWorkers(): Promise<void> {
  for (const timer of timers) clearInterval(timer);
  timers = [];
  await Promise.all(workers.map((worker) => worker.close().catch(() => undefined)));
  workers = [];
  if (schedulerQueue) {
    await schedulerQueue.close().catch(() => undefined);
    schedulerQueue = null;
  }
  await closeEmailQueue();
}
