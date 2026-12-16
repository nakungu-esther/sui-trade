import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { signSessionToken } from "../../lib/tokens";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

function account() {
  const suffix = randomUUID().slice(0, 8);
  return {
    fullName: "Amina Nakato",
    email: `amina.${suffix}@example.com`,
    password: "correct-horse-battery-1",
  };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("authentication", () => {
  it("registers a user, starts a session, and hides the password", async () => {
    const body = account();
    const response = await request(app).post("/api/auth/register").send(body);
    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.data.user.fullName).toBe(body.fullName);
    expect(response.body.data.user.email).toBe(body.email);
    expect(response.body.data.user.status).toBe("ACTIVE");
    expect(response.body.data.user.platformRole).toBe("USER");
    expect(response.body.data.user.passwordHash).toBeUndefined();
    expect(response.body.data.csrfToken).toEqual(expect.any(String));
    expect(JSON.stringify(response.body)).not.toContain(body.password);
    expect(JSON.stringify(response.body)).not.toContain("passwordHash");
    const setCookie = response.headers["set-cookie"];
    expect(JSON.stringify(setCookie)).toContain("st_session");
    expect(JSON.stringify(setCookie)).toContain("HttpOnly");

    const stored = await prisma.user.findUnique({ where: { email: body.email } });
    expect(stored?.passwordHash.startsWith("$2")).toBe(true);
    expect(stored?.passwordHash).not.toContain(body.password);
    const notification = await prisma.notification.findFirst({ where: { userId: stored?.id } });
    expect(notification?.type).toBe("account.created");
  });

  it("rejects duplicate emails and invalid registration payloads", async () => {
    const body = account();
    expect((await request(app).post("/api/auth/register").send(body)).status).toBe(201);
    const duplicate = await request(app).post("/api/auth/register").send(body);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("EMAIL_IN_USE");

    const invalid = await request(app).post("/api/auth/register").send({ ...body, email: "not-an-email", password: "short" });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe("VALIDATION_ERROR");

    const mixedCase = await request(app).post("/api/auth/register").send({
      ...body,
      email: body.email.toUpperCase(),
    });
    expect(mixedCase.status).toBe(409);
    expect(mixedCase.body.error.code).toBe("EMAIL_IN_USE");
  });

  it("normalizes the email and rejects a weak password or a role in the body", async () => {
    const created = await request(app).post("/api/auth/register").send({
      fullName: "Amina Nakato",
      email: "  Amina.User@Example.com ",
      password: "correct-horse-battery-1",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.user.email).toBe("amina.user@example.com");

    const weak = await request(app).post("/api/auth/register").send({
      fullName: "Amina Nakato",
      email: "weak@example.com",
      password: "correcthorsebattery",
    });
    expect(weak.status).toBe(422);
    expect(weak.body.error.code).toBe("VALIDATION_ERROR");

    const escalated = await request(app).post("/api/auth/register").send({
      fullName: "Amina Nakato",
      email: "admin@example.com",
      password: "correct-horse-battery-1",
      platformRole: "PLATFORM_ADMIN",
    });
    expect(escalated.status).toBe(422);
    expect(escalated.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("logs in, returns the current user, and rejects a bad password without storing it", async () => {
    const body = account();
    await request(app).post("/api/auth/register").send(body);
    const agent = request.agent(app);
    const failed = await agent.post("/api/auth/login").send({ email: body.email, password: "wrong-password-1" });
    expect(failed.status).toBe(401);
    expect(failed.body.error.code).toBe("INVALID_CREDENTIALS");
    const audit = await prisma.auditLog.findFirst({ where: { action: "auth.login_failed" } });
    expect(JSON.stringify(audit?.metadata)).not.toContain("wrong-password-1");

    const unauthenticated = await request(app).get("/api/auth/me");
    expect(unauthenticated.status).toBe(401);

    const loggedIn = await agent.post("/api/auth/login").send({ email: body.email, password: body.password });
    expect(loggedIn.status).toBe(200);
    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.data.user).toMatchObject({
      id: expect.any(String),
      fullName: body.fullName,
      email: body.email,
      status: "ACTIVE",
    });
    expect(me.body.data.user.passwordHash).toBeUndefined();
    expect(me.body.data.user.createdAt).toEqual(expect.any(String));
  });

  it("rejects login and an existing session when the account is suspended or deactivated", async () => {
    const body = account();
    const agent = request.agent(app);
    const registered = await agent.post("/api/auth/register").send(body);
    const userId = registered.body.data.user.id as string;

    await prisma.user.update({ where: { id: userId }, data: { status: "SUSPENDED" } });
    const suspendedSession = await agent.get("/api/auth/me");
    expect(suspendedSession.status).toBe(403);
    expect(suspendedSession.body.error.code).toBe("ACCOUNT_SUSPENDED");

    const wrongPassword = await request(app).post("/api/auth/login").send({ email: body.email, password: "wrong-password-1" });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");

    const suspended = await request(app).post("/api/auth/login").send({ email: body.email, password: body.password });
    expect(suspended.status).toBe(403);
    expect(suspended.body.error.code).toBe("ACCOUNT_SUSPENDED");
    expect(JSON.stringify(suspended.body)).not.toContain(body.password);

    await prisma.user.update({ where: { id: userId }, data: { status: "DEACTIVATED" } });
    const deactivated = await request(app).post("/api/auth/login").send({ email: body.email, password: body.password });
    expect(deactivated.status).toBe(403);
    expect(deactivated.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("rejects an invalid token and an expired token", async () => {
    const invalid = await request(app).get("/api/auth/me").set("Authorization", "Bearer not-a-token");
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe("TOKEN_INVALID");

    const expired = await signSessionToken({
      userId: randomUUID(),
      sessionId: randomUUID(),
      jti: randomUUID(),
      expiresAt: new Date(Date.now() - 60_000),
    });
    const expiredResponse = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${expired}`);
    expect(expiredResponse.status).toBe(401);
    expect(expiredResponse.body.error.code).toBe("TOKEN_EXPIRED");
    expect(JSON.stringify(expiredResponse.body)).not.toContain(expired);
  });

  it("requires a CSRF token to log out and then rejects the revoked session", async () => {
    const body = account();
    const agent = request.agent(app);
    const registered = await agent.post("/api/auth/register").send(body);
    const csrf = registered.body.data.csrfToken as string;

    const missing = await agent.post("/api/auth/logout");
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe("CSRF_FAILED");

    const loggedOut = await agent.post("/api/auth/logout").set("x-csrf-token", csrf);
    expect(loggedOut.status).toBe(200);
    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(401);
  });

  it("returns zero financial figures for a new account", async () => {
    const agent = request.agent(app);
    await agent.post("/api/auth/register").send(account());
    const summary = await agent.get("/api/dashboard/summary");
    expect(summary.status).toBe(200);
    expect(summary.body.data.totalInvoices).toBe(0);
    expect(summary.body.data.confirmedPayments).toBe(0);
    expect(summary.body.data.pendingPayments).toBe(0);
    expect(summary.body.data.completedSettlements).toBe(0);
    expect(summary.body.data.failedTransactions).toBe(0);
    expect(summary.body.data.recentTransactions).toEqual([]);
    expect(summary.body.data.paymentActivity).toHaveLength(14);
    expect(summary.body.data.paymentActivity.every((day: { count: number }) => day.count === 0)).toBe(true);
    expect(summary.body.data.unreadNotifications).toBe(1);
    expect(summary.body.data.scope).toBe("account");
  });

  it("hides audit logs from members and shows them to a platform administrator", async () => {
    const agent = request.agent(app);
    const registered = await agent.post("/api/auth/register").send(account());
    const denied = await agent.get("/api/audit-logs");
    expect(denied.status).toBe(403);

    await prisma.user.update({
      where: { id: registered.body.data.user.id as string },
      data: { platformRole: "PLATFORM_ADMIN" },
    });
    const allowed = await agent.get("/api/audit-logs");
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.entries.some((entry: { action: string }) => entry.action === "auth.register")).toBe(true);
    expect(JSON.stringify(allowed.body)).not.toContain("passwordHash");
    expect(JSON.stringify(allowed.body)).not.toContain("$2");
  });
});
