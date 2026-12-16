import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { closeRedis } from "./lib/redis";
import { drainNotificationEvents } from "./modules/notifications/events";
import { startNotificationWorkers, stopNotificationWorkers } from "./modules/notifications/workers";

const app = createApp();
const server = app.listen(env.port, "0.0.0.0", () => {
  logger.info({ port: env.port, network: env.suiNetwork }, "SuiTrade API listening");
});

if (env.isProduction && env.email.provider === "log") {
  logger.warn("EMAIL_PROVIDER is log. Emails are logged and recorded as SKIPPED, not sent.");
}
startNotificationWorkers().catch((error: unknown) => {
  logger.error({ err: error }, "Notification workers did not start; queued emails stay in the database");
});

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down");
  server.close(async () => {
    await stopNotificationWorkers();
    await drainNotificationEvents();
    await prisma.$disconnect();
    await closeRedis();
    process.exit(0);
  });
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
