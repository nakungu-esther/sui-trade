import type { Response } from "express";
import { env } from "../config/env";

export const SESSION_COOKIE = "st_session";
export const CSRF_COOKIE = "st_csrf";

export function setAuthCookies(res: Response, token: string, csrfToken: string): void {
  const base = {
    secure: env.cookieSecure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: env.sessionTtlSeconds * 1000,
  };
  res.setHeader("Cache-Control", "no-store");
  res.cookie(SESSION_COOKIE, token, { ...base, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrfToken, { ...base, httpOnly: false });
}

export function clearAuthCookies(res: Response): void {
  const base = {
    secure: env.cookieSecure,
    sameSite: "lax" as const,
    path: "/",
  };
  res.clearCookie(SESSION_COOKIE, { ...base, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...base, httpOnly: false });
}
