import { randomUUID } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

function account() {
  return { fullName: "Amina Boundary", email: `amina.${randomUUID().slice(0, 8)}@example.com`, password: "correct-horse-battery-1" };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("session cookies", () => {
  it("sets an HttpOnly, SameSite=Lax session cookie that lasts the session lifetime, and a readable CSRF cookie", async () => {
    const response = await request(app).post("/api/auth/register").send(account());
    expect(response.status).toBe(201);
    const cookies = response.headers["set-cookie"] as unknown as string[];
    const session = cookies.find((cookie) => cookie.startsWith("st_session="));
    const csrf = cookies.find((cookie) => cookie.startsWith("st_csrf="));
    expect(session).toMatch(/; HttpOnly/);
    expect(session).toMatch(/; SameSite=Lax/);
    expect(session).toMatch(/; Path=\//);
    expect(session).toMatch(/; Max-Age=43200/);
    expect(csrf).not.toMatch(/HttpOnly/);
    expect(csrf).toMatch(/; SameSite=Lax/);
    expect(response.headers["cache-control"]).toBe("no-store");
    // The session token is only in the cookie, never in the JSON body.
    const token = session?.split(";")[0]?.slice("st_session=".length) ?? "";
    expect(token.length).toBeGreaterThan(20);
    expect(JSON.stringify(response.body)).not.toContain(token);
  });

  it("clears both cookies on logout and refuses the old token afterwards", async () => {
    const agent = request.agent(app);
    const registered = await agent.post("/api/auth/register").send(account());
    const cookies = registered.headers["set-cookie"] as unknown as string[];
    const token = cookies.find((cookie) => cookie.startsWith("st_session="))?.split(";")[0] ?? "";
    const logout = await agent.post("/api/auth/logout").set("x-csrf-token", registered.body.data.csrfToken);
    expect(logout.status).toBe(200);
    const cleared = (logout.headers["set-cookie"] as unknown as string[]).join("\n");
    expect(cleared).toMatch(/st_session=;.*Expires=Thu, 01 Jan 1970/);
    expect(cleared).toMatch(/st_csrf=;.*Expires=Thu, 01 Jan 1970/);
    expect((await request(app).get("/api/auth/me").set("cookie", token)).status).toBe(401);
  });

  it("refuses a session whose stored expiry has passed, even though its token is still signed and unexpired", async () => {
    const agent = request.agent(app);
    const registered = await agent.post("/api/auth/register").send(account());
    expect((await agent.get("/api/auth/me")).status).toBe(200);
    await prisma.session.updateMany({ where: { userId: registered.body.data.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const response = await agent.get("/api/auth/me");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHENTICATED");
  });
});

describe("API authorization does not depend on the web app", () => {
  // Called straight at the API: no Next.js proxy, no page redirect. Each must refuse on its own.
  it.each([
    "/api/auth/me",
    "/api/businesses/me",
    "/api/invoices",
    "/api/dashboard/summary",
    "/api/notifications",
    "/api/disputes",
    "/api/refunds",
    "/api/audit-logs",
    "/api/account/export",
    "/api/admin/risk/alerts",
    "/api/admin/disputes",
    "/api/verifications",
    "/api/admin/developer/monitoring",
    "/api/developer/businesses/6f1c2b8e-0000-4000-8000-000000000000/api-keys",
  ])("GET %s without a session is 401", async (path) => {
    const response = await request(app).get(path);
    expect(response.status).toBe(401);
  });

  it("ignores page-level signals such as a forged x-forwarded-for or referer", async () => {
    const response = await request(app)
      .get("/api/dashboard/summary")
      .set("x-forwarded-for", "127.0.0.1")
      .set("referer", "http://localhost:3000/dashboard");
    expect(response.status).toBe(401);
  });
});

/**
 * The login rate limiter is keyed by req.ip. These tests load the API with a low limit and each
 * TRUST_PROXY setting, and send the forwarding headers the web proxy now sends.
 */
describe("login rate limit and forwarded addresses", () => {
  const LIMIT = 3;
  const loaded: Array<{ disconnect: () => Promise<void> }> = [];

  async function appWith(trustProxy: "true" | "false"): Promise<Express> {
    vi.resetModules();
    process.env.TRUST_PROXY = trustProxy;
    process.env.AUTH_RATE_LIMIT_MAX = String(LIMIT);
    try {
      const { createApp: fresh } = await import("../../app");
      const { prisma: freshPrisma } = await import("../../lib/prisma");
      loaded.push({ disconnect: () => freshPrisma.$disconnect() });
      return fresh();
    } finally {
      process.env.TRUST_PROXY = "false";
      process.env.AUTH_RATE_LIMIT_MAX = "1000";
    }
  }

  afterAll(async () => {
    for (const instance of loaded) await instance.disconnect();
  });

  async function attempt(target: Express, forwardedFor?: string) {
    const call = request(target)
      .post("/api/auth/login")
      .send({ email: `nobody.${randomUUID().slice(0, 8)}@example.com`, password: "wrong-password-1" });
    if (forwardedFor !== undefined) call.set("x-forwarded-for", forwardedFor);
    return (await call).status;
  }

  it("with TRUST_PROXY=false, a client cannot reset its limit by rotating x-forwarded-for", async () => {
    const target = await appWith("false");
    const statuses: number[] = [];
    for (let i = 1; i <= LIMIT + 3; i += 1) statuses.push(await attempt(target, `203.0.113.${i}`));
    expect(statuses).toEqual([401, 401, 401, 429, 429, 429]);
  });

  it("with TRUST_PROXY=true, each client address forwarded by the web proxy has its own limit", async () => {
    const target = await appWith("true");
    const first: number[] = [];
    for (let i = 0; i < LIMIT + 1; i += 1) first.push(await attempt(target, "198.51.100.7"));
    expect(first).toEqual([401, 401, 401, 429]);
    // Another client is not locked out by the first one.
    expect(await attempt(target, "198.51.100.8")).toBe(401);
  });

  it("with TRUST_PROXY=true, the API trusts exactly one hop: only the last address counts", async () => {
    const target = await appWith("true");
    const statuses: number[] = [];
    // A client-written value ahead of the real address changes nothing.
    for (let i = 1; i <= LIMIT + 2; i += 1) statuses.push(await attempt(target, `203.0.113.${i}, 198.51.100.9`));
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});
