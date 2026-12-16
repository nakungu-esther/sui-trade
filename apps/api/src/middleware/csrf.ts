import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/errors";
import { csrfTokenForSession, csrfTokensMatch } from "../lib/tokens";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function csrfMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  if (!req.sessionId) {
    next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
    return;
  }
  const expected = csrfTokenForSession(req.sessionId);
  if (!csrfTokensMatch(req.header("x-csrf-token"), expected)) {
    next(new AppError(403, "CSRF_FAILED", "This action could not be verified. Refresh the page and try again."));
    return;
  }
  next();
}
