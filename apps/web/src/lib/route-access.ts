/**
 * Which pages need a signed-in user. Deny by default: any page not listed here as public or
 * guest-only is protected, so a new page is protected unless someone decides otherwise.
 */
export type RouteAccess = "public" | "guest-only" | "protected";

/** Pages anyone may open. Exact paths only. */
const PUBLIC_PAGES = new Set(["/", "/forgot-password", "/reset-password", "/verify-email"]);

/** Sign-in pages: open to visitors, and a signed-in user is sent on to their workspace instead. */
const GUEST_ONLY_PAGES = new Set(["/login", "/register"]);

/** `/invoices/public/<token>`: the token is exactly 43 base64url characters, as the API requires. */
const PUBLIC_INVOICE = /^\/invoices\/public\/[A-Za-z0-9_-]{43}$/;

export function routeAccess(pathname: string): RouteAccess {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (PUBLIC_PAGES.has(path)) return "public";
  if (GUEST_ONLY_PAGES.has(path)) return "guest-only";
  if (PUBLIC_INVOICE.test(path)) return "public";
  return "protected";
}
