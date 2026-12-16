import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { logger } from "../lib/logger";
import { requestStore } from "../lib/request-store";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header("x-request-id");
  const requestId = incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
  req.requestId = requestId;
  res.setHeader("x-request-id", requestId);
  res.setHeader("Cache-Control", "no-store");
  const started = Date.now();
  res.on("finish", () => {
    logger.info(
      {
        requestId,
        method: req.method,
        path: req.originalUrl.split("?")[0],
        status: res.statusCode,
        durationMs: Date.now() - started,
      },
      "request",
    );
  });
  requestStore.run({ requestId, userAgent: req.header("user-agent")?.slice(0, 255) ?? null }, next);
}
