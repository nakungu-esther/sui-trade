import type { NextFunction, Request, Response } from "express";
import type { ZodType } from "zod";
import { AppError, validationDetails } from "./errors";

export type RequestMeta = {
  ipAddress: string | null;
  userAgent: string | null;
};

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };
}

export function requestMeta(req: Request): RequestMeta {
  return {
    ipAddress: req.ip?.slice(0, 64) ?? null,
    userAgent: req.header("user-agent")?.slice(0, 255) ?? null,
  };
}

export function firstQuery(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", validationDetails(parsed.error));
  }
  return parsed.data;
}
