import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError, validationDetails } from "../lib/errors";
import { logger } from "../lib/logger";

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    error: { code: "NOT_FOUND", message: "Resource not found" },
  });
}

/** Errors raised by express.json/express.raw carry a client status and a type. Never echo their message. */
function bodyParserError(error: unknown): { status: number; error: { code: string; message: string } } | null {
  if (typeof error !== "object" || error === null) return null;
  const { status, type } = error as { status?: unknown; type?: unknown };
  if (typeof status !== "number" || typeof type !== "string" || status < 400 || status >= 500) return null;
  if (type === "entity.too.large") {
    return { status: 413, error: { code: "PAYLOAD_TOO_LARGE", message: "The request body is too large" } };
  }
  if (type === "encoding.unsupported" || type === "charset.unsupported") {
    return { status: 415, error: { code: "UNSUPPORTED_ENCODING", message: "Unsupported request encoding" } };
  }
  return { status: 400, error: { code: "MALFORMED_REQUEST", message: "The request body could not be read" } };
}

export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  const requestId = req.requestId;
  if (error instanceof ZodError) {
    res.status(422).json({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: validationDetails(error),
        requestId,
      },
    });
    return;
  }
  if (error instanceof AppError) {
    if (error.status >= 500) {
      logger.error({ err: error, requestId }, error.message);
    }
    res.status(error.status).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
        requestId,
      },
    });
    return;
  }
  const parserError = bodyParserError(error);
  if (parserError) {
    res.status(parserError.status).json({ success: false, error: { ...parserError.error, requestId } });
    return;
  }
  logger.error({ err: error, requestId }, "Unhandled error");
  res.status(500).json({
    success: false,
    error: { code: "INTERNAL_ERROR", message: "Something went wrong", requestId },
  });
}
