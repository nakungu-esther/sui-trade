import { Redis } from "ioredis";
import { env } from "../config/env";
import { logger } from "./logger";

let client: Redis | null = null;

export function getRedis(): Redis | null {
  if (!env.redisUrl) return null;
  if (!client) {
    client = new Redis(env.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 2_000,
    });
    client.on("error", (error: unknown) => {
      logger.warn({ err: error }, "Redis client error");
    });
  }
  return client;
}

export async function pingRedis(): Promise<"up" | "down"> {
  const redis = getRedis();
  if (!redis) return "down";
  try {
    if (redis.status === "wait" || redis.status === "end") {
      await redis.connect();
    }
    const result = await redis.ping();
    return result === "PONG" ? "up" : "down";
  } catch (error) {
    logger.warn({ err: error }, "Redis ping failed");
    return "down";
  }
}

export async function closeRedis(): Promise<void> {
  if (!client) return;
  const current = client;
  client = null;
  try {
    await current.quit();
  } catch {
    current.disconnect();
  }
}
