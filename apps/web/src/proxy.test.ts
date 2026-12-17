import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeAccess } from "./lib/route-access";
import { checkSession } from "./lib/session-check";
import { config, proxy } from "./proxy";

const VALID = "eyJhbGciOiJIUzI1NiJ9.eyJzaWQiOiJ2YWxpZCJ9.c2lnbmF0dXJl";
const REVOKED = "eyJhbGciOiJIUzI1NiJ9.eyJzaWQiOiJyZXZva2VkIn0.c2lnbmF0dXJl";
const SUSPENDED = "eyJhbGciOiJIUzI1NiJ9.eyJzaWQiOiJzdXNwZW5kZWQifQ.c2lnbmF0dXJl";
const TOKEN = "A".repeat(43);

/** A stand-in for GET /api/auth/me: VALID is signed in, REVOKED gets 401, SUSPENDED 403. */
let apiCalls: string[] = [];
let apiDown = false;

function fakeApi() {
  return vi.fn(async (url: URL | string, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get("cookie") ?? "";
    apiCalls.push(`${String(url)} ${cookie}`);
    if (apiDown) throw new TypeError("fetch failed");
    if (cookie === `st_session=${VALID}`) return new Response("{}", { status: 200 });
    if (cookie === `st_session=${SUSPENDED}`) return new Response("{}", { status: 403 });
    return new Response("{}", { status: 401 });
  });
}

function visit(path: string, session?: string) {
  const headers: Record<string, string> = {};
  if (session !== undefined) headers.cookie = `st_session=${session}; st_csrf=csrf-value`;
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
}

function location(response: Response): string | null {
  const value = response.headers.get("location");
  if (!value) return null;
  const url = new URL(value);
  return `${url.pathname}${url.search}`;
}

const passesThrough = (response: Response) => response.headers.get("x-middleware-next") === "1";

beforeEach(() => {
  apiCalls = [];
  apiDown = false;
  process.env.API_URL = "http://api.internal:4000";
  vi.stubGlobal("fetch", fakeApi());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("protected pages", () => {
  it.each(["/dashboard", "/invoices", "/invoices/7d0e/edit", "/risk/cases", "/settings/security", "/home", "/dashboard/developers/docs", "/no-such-page"])(
    "redirects a signed-out visitor from %s to /login before rendering",
    async (path) => {
      const response = await visit(path);
      expect(response.status).toBe(307);
      expect(location(response)?.startsWith("/login")).toBe(true);
      expect(apiCalls).toEqual([]);
    },
  );

  it("keeps the page as a safe next path, with its query", async () => {
    const response = await visit("/invoices/42?tab=items");
    expect(location(response)).toBe("/login?next=%2Finvoices%2F42%3Ftab%3Ditems");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the page to a signed-in user", async () => {
    const response = await visit("/dashboard", VALID);
    expect(passesThrough(response)).toBe(true);
    expect(apiCalls).toEqual([`http://api.internal:4000/api/auth/me st_session=${VALID}`]);
  });

  it("redirects a revoked or expired session and clears its cookies", async () => {
    const response = await visit("/dashboard", REVOKED);
    expect(location(response)).toBe("/login?next=%2Fdashboard");
    const cleared = response.headers.getSetCookie().join("\n");
    expect(cleared).toMatch(/st_session=;.*Max-Age=0/i);
    expect(cleared).toMatch(/st_csrf=;.*Max-Age=0/i);
  });

  it("treats a suspended account as signed out", async () => {
    expect(location(await visit("/dashboard", SUSPENDED))).toBe("/login?next=%2Fdashboard");
  });

  it("does not send a malformed cookie to the API", async () => {
    const response = await visit("/dashboard", "not a token\r\nx: y".replace(/\s/g, ""));
    expect(location(response)).toBe("/login?next=%2Fdashboard");
    expect(apiCalls).toEqual([]);
  });

  it("fails closed with 503 when the session cannot be checked", async () => {
    apiDown = true;
    const response = await visit("/dashboard", VALID);
    expect(response.status).toBe(503);
    expect(passesThrough(response)).toBe(false);
  });

  it("does not put the session token in the redirect or the response body", async () => {
    const response = await visit("/dashboard", REVOKED);
    expect(response.headers.get("location")).not.toContain(REVOKED);
    expect(await response.text()).not.toContain(REVOKED);
  });
});

describe("public pages", () => {
  it.each(["/", "/forgot-password", "/reset-password", "/verify-email", `/invoices/public/${TOKEN}`])(
    "serves %s to anyone without asking the API",
    async (path) => {
      const response = await visit(path);
      expect(passesThrough(response)).toBe(true);
      expect(apiCalls).toEqual([]);
    },
  );

  it.each([
    "/invoices/public/short",
    `/invoices/public/${TOKEN}/edit`,
    `/invoices/public/${TOKEN}/../../dashboard`,
    "/invoices/public",
    "/invoices/publicx",
  ])("does not treat %s as a public invoice", (path) => {
    expect(routeAccess(path)).toBe("protected");
  });
});

describe("login and registration", () => {
  it.each(["/login", "/register"])("shows %s to a visitor", async (path) => {
    expect(passesThrough(await visit(path))).toBe(true);
  });

  it.each(["/login", "/register"])("sends a signed-in user from %s to /home", async (path) => {
    expect(location(await visit(path, VALID))).toBe("/home");
  });

  it("keeps a safe next when sending a signed-in user on", async () => {
    expect(location(await visit("/login?next=%2Finvoices%2F42", VALID))).toBe("/home?next=%2Finvoices%2F42");
  });

  it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/.//evil.example", "javascript:alert(1)"])(
    "drops the unsafe next %s",
    async (next) => {
      const response = await visit(`/login?next=${encodeURIComponent(next)}`, VALID);
      expect(location(response)).toBe("/home");
      expect(new URL(response.headers.get("location") ?? "").origin).toBe("http://localhost:3000");
    },
  );

  it("shows the sign-in page and clears cookies for a revoked session", async () => {
    const response = await visit("/login", REVOKED);
    expect(passesThrough(response)).toBe(true);
    expect(response.headers.getSetCookie().join("\n")).toMatch(/st_session=;.*Max-Age=0/i);
  });

  it("shows the sign-in page when the session cannot be checked", async () => {
    apiDown = true;
    expect(passesThrough(await visit("/login", VALID))).toBe(true);
  });
});

describe("matcher", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);
  it.each(["/dashboard", "/login", "/invoices/42", "/home", "/"])("runs on %s", (path) => {
    expect(matcher.test(path)).toBe(true);
  });
  it.each(["/api/auth/me", "/_next/static/chunks/app.js", "/_next/image", "/favicon.ico", "/robots.txt"])("skips %s", (path) => {
    expect(matcher.test(path)).toBe(false);
  });
});

describe("session check", () => {
  it("asks the API on every check, so a logout takes effect on the next page", async () => {
    expect(await checkSession(VALID)).toBe("signed-in");
    expect(await checkSession(VALID)).toBe("signed-in");
    expect(apiCalls).toHaveLength(2);
    expect(await checkSession(REVOKED)).toBe("signed-out");
    expect(apiCalls).toHaveLength(3);
  });

  it("reports unavailable for an unexpected API status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    expect(await checkSession(VALID)).toBe("unavailable");
  });
});
