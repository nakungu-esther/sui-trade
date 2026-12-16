import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { env } from "../config/env";

/**
 * Limits actions that send notifications or email (issuing invoices, adding wallets, and so on).
 * Keyed by the signed-in user, so one account cannot flood other members' inboxes from many IPs.
 * Must run after authenticate.
 */
export function sensitiveActionLimiter(options: { limit?: number; windowMs?: number } = {}) {
  return rateLimit({
    windowMs: options.windowMs ?? 15 * 60 * 1000,
    limit: options.limit ?? env.sensitiveRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => (req.user ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`),
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests for this action. Try again later.",
          requestId: req.requestId,
        },
      });
    },
  });
}
