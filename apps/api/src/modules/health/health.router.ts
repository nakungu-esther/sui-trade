import { Router } from "express";
import { env } from "../../config/env";
import { asyncHandler } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { pingRedis } from "../../lib/redis";

export const healthRouter = Router();

healthRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    let database: "up" | "down" = "down";
    try {
      await prisma.$queryRaw`SELECT 1`;
      database = "up";
    } catch {
      database = "down";
    }
    const redis = env.redisUrl ? await pingRedis() : "unconfigured";
    if (database === "down") {
      res.status(503).json({
        success: false,
        error: {
          code: "DATABASE_UNAVAILABLE",
          message: "Database is unavailable",
          details: { database, redis },
        },
      });
      return;
    }
    res.json({
      success: true,
      data: { status: "ok", service: "suitrade-api", database, redis },
    });
  }),
);
