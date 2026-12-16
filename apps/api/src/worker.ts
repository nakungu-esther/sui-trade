import { env } from "./config/env";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { closeRedis } from "./lib/redis";
import { drainNotificationEvents } from "./modules/notifications/events";
import { startNotificationWorkers, stopNotificationWorkers } from "./modules/notifications/workers";

/**
 * Standalone notification worker: email delivery and scheduled reminders.
 * Run with `pnpm --filter @suitrade/api worker`, and set NOTIFICATION_WORKERS=off on API instances.
 */
async function main() {
  if (!env.redisUrl) {
    logger.warn("REDIS_URL is not set. This worker will use in-process timers; run only one copy.");
  }
  await startNotificationWorkers({ force: true });
}

async function shutdown(signal: string) {
  logger.info({ signal }, "Stopping notification worker");
  await stopNotificationWorkers();
  await drainNotificationEvents();
  await prisma.$disconnect();
  await closeRedis();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch((error: unknown) => {
  logger.fatal({ err: error }, "Notification worker failed to start");
  process.exit(1);
});
