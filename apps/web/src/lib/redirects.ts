import type { PlatformRole } from "@suitrade/shared";

/**
 * Where each platform role lands after signing in.
 *
 * The administration console does not exist yet, so platform administrators and risk reviewers
 * land on the risk workspace, which both roles can already use. Change this one constant when
 * the console is built.
 */
export const ADMIN_WORKSPACE_PATH = "/risk";
export const BUSINESS_WORKSPACE_PATH = "/dashboard";

export function landingPathFor(platformRole: PlatformRole): string {
  return platformRole === "PLATFORM_ADMIN" || platformRole === "RISK_REVIEWER" ? ADMIN_WORKSPACE_PATH : BUSINESS_WORKSPACE_PATH;
}

const BASE = "https://suitrade.invalid";
const MAX_LENGTH = 2048;
/** Never sent back to: signing in again, the landing route itself, or raw API responses. */
const BLOCKED_PREFIXES = ["/login", "/register", "/home", "/api"];

function hasUnsafeCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f || character === "\\") return true;
  }
  return false;
}

/**
 * Returns a same-site path to continue to after signing in, or null.
 *
 * Only a path on this site is accepted. Absolute URLs, protocol-relative URLs (`//host`),
 * backslash tricks (`/\host`), control characters and paths that normalise to `//host`
 * (such as `/.//host`) are refused, so `?next=` cannot be used to send users to another site.
 */
export function safeNextPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (hasUnsafeCharacter(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const path = url.pathname;
  if (path.startsWith("//")) return null;
  if (BLOCKED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return null;
  return `${path}${url.search}${url.hash}`;
}

/** `/home`, carrying a safe `next` when there is one. */
export function homeHref(next: unknown): string {
  const safe = safeNextPath(next);
  return safe ? `/home?next=${encodeURIComponent(safe)}` : "/home";
}

/** `/login`, carrying a safe `next` when there is one. */
export function loginHref(next: unknown): string {
  const safe = safeNextPath(next);
  return safe ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}

/** Where `/home` sends a signed-in user: a safe `next`, or the landing page for their role. */
export function postLoginDestination(platformRole: PlatformRole, next: unknown): string {
  return safeNextPath(next) ?? landingPathFor(platformRole);
}

/** `/login` or `/register`, carrying a safe `next` so it survives switching between the two. */
export function authPageHref(page: "/login" | "/register", next: unknown): string {
  const safe = safeNextPath(next);
  return safe ? `${page}?next=${encodeURIComponent(safe)}` : page;
}
