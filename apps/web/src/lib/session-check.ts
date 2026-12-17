/**
 * Asks the API whether a session cookie is still valid, before a protected page renders.
 *
 * The web server holds no signing key: the API decides, checking the signature, expiry,
 * revocation and account status exactly as it does for every data request. The token is sent
 * only to the API's own address and is never logged.
 */

export const SESSION_COOKIE = "st_session";
export const CSRF_COOKIE = "st_csrf";

export type SessionState = "signed-in" | "signed-out" | "unavailable";

/** A signed session token is a compact JWT. Anything else is not sent to the API at all. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 4096;
const TIMEOUT_MS = 3000;

export function looksLikeSessionToken(token: string | undefined): token is string {
  return typeof token === "string" && token.length > 0 && token.length <= MAX_TOKEN_LENGTH && TOKEN_SHAPE.test(token);
}

/**
 * Every call asks the API; nothing is cached. A cached "signed-in" kept serving page shells for a
 * few seconds after logout, so each protected page request costs one GET /api/auth/me instead.
 */
export async function checkSession(
  token: string | undefined,
  options: { apiUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<SessionState> {
  if (!looksLikeSessionToken(token)) return "signed-out";

  const apiUrl = options.apiUrl ?? process.env.API_URL ?? "http://localhost:4000";
  const fetchImpl = options.fetchImpl ?? fetch;
  let status: number;
  try {
    const response = await fetchImpl(new URL("/api/auth/me", apiUrl), {
      method: "GET",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    await response.body?.cancel();
  } catch {
    return "unavailable";
  }

  if (status === 200) return "signed-in";
  // 401: no valid session. 403: the account is suspended or deactivated. Both mean "not signed in" for pages.
  if (status === 401 || status === 403) return "signed-out";
  return "unavailable";
}
