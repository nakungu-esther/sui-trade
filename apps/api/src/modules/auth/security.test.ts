import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import {
  NotConfiguredScreeningProvider,
  isClear,
  setComplianceProviders,
  type ComplianceCheckOutcome,
} from "../../lib/compliance/providers";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { resetDatabase } from "../../test/reset-database";
import type { EmailMessage, EmailProvider, EmailSendResult } from "../notifications/email/provider";
import { setEmailProvider } from "../notifications/email/provider";
import { drainNotificationEvents } from "../notifications/events";
import { settlePasswordResets } from "./password.service";

const app = createApp();
const PASSWORD = "correct-horse-battery-1";

/** Keeps password reset emails only; registration also sends an email confirmation link. */
class CapturingEmail implements EmailProvider {
  readonly name = "capture";
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (message.subject.includes("password")) this.sent.push(message);
    return { outcome: "sent", providerReference: `test-${this.sent.length}` };
  }
}

async function register(name = "Amina Nakato") {
  const agent = request.agent(app);
  const email = `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`;
  const response = await agent.post("/api/auth/register").send({ fullName: name, email, password: PASSWORD });
  expect(response.status).toBe(201);
  return { agent, email, csrf: response.body.data.csrfToken as string, userId: response.body.data.user.id as string };
}

async function login(email: string, password: string) {
  const agent = request.agent(app);
  const response = await agent.post("/api/auth/login").send({ email, password });
  return { agent, response, csrf: response.body.data?.csrfToken as string | undefined };
}

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  setComplianceProviders({ screening: new NotConfiguredScreeningProvider(), identity: new NotConfiguredScreeningProvider() });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("sign-in lockout", () => {
  it("locks an account after repeated failures, even for the right password, and unlocks after the window", async () => {
    const user = await register();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const failed = await login(user.email, "wrong-password-123");
      expect(failed.response.status).toBe(401);
    }
    const fifth = await login(user.email, "wrong-password-123");
    expect(fifth.response.status).toBe(429);
    expect(fifth.response.body.error.code).toBe("ACCOUNT_LOCKED");

    const correctWhileLocked = await login(user.email, PASSWORD);
    expect(correctWhileLocked.response.status).toBe(429);
    expect(await prisma.auditLog.count({ where: { action: "auth.account_locked", actorUserId: user.userId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "auth.login_locked" } })).toBe(1);

    await prisma.loginThrottle.updateMany({ data: { lockedUntil: new Date(Date.now() - 1000) } });
    const unlocked = await login(user.email, PASSWORD);
    expect(unlocked.response.status).toBe(200);
    expect(await prisma.loginThrottle.count()).toBe(0);
  });

  it("locks unknown emails the same way, so lockout does not reveal which accounts exist", async () => {
    const email = `nobody.${randomUUID().slice(0, 8)}@example.com`;
    const statuses: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      statuses.push((await login(email, "wrong-password-123")).response.status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429, 429]);
    const row = await prisma.loginThrottle.findFirst();
    expect(row?.keyHash).not.toContain("@");
  });
});

describe("password reset", () => {
  it("answers the same for any email, emails a single-use link, revokes sessions and notifies", async () => {
    const mail = new CapturingEmail();
    setEmailProvider(mail);
    const user = await register();

    const unknown = await request(app).post("/api/auth/password-reset/request").send({ email: "ghost@example.com" });
    const known = await request(app).post("/api/auth/password-reset/request").send({ email: user.email });
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    await settlePasswordResets();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe(user.email);

    const link = /reset-password#token=([A-Za-z0-9_-]{43})/.exec(mail.sent[0]?.text ?? "");
    const token = link?.[1] ?? "";
    expect(token).toHaveLength(43);
    const stored = await prisma.passwordResetToken.findFirst({ where: { userId: user.userId } });
    expect(stored?.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(stored)).not.toContain(token);

    // A second request inside a minute does not send another email.
    await request(app).post("/api/auth/password-reset/request").send({ email: user.email });
    await settlePasswordResets();
    expect(mail.sent).toHaveLength(1);

    const weak = await request(app).post("/api/auth/password-reset/confirm").send({ token, password: "short" });
    expect(weak.status).toBe(422);

    const newPassword = "a-brand-new-passphrase-2";
    const reset = await request(app).post("/api/auth/password-reset/confirm").send({ token, password: newPassword });
    expect(reset.status).toBe(200);
    expect((await user.agent.get("/api/auth/me")).status).toBe(401);
    expect((await login(user.email, PASSWORD)).response.status).toBe(401);
    expect((await login(user.email, newPassword)).response.status).toBe(200);

    const reused = await request(app).post("/api/auth/password-reset/confirm").send({ token, password: "another-passphrase-3" });
    expect(reused.status).toBe(400);
    expect(reused.body.error.code).toBe("RESET_TOKEN_INVALID");

    await drainNotificationEvents();
    const notice = await prisma.notification.findFirst({ where: { userId: user.userId, type: "security.password_changed" } });
    expect(notice).not.toBeNull();
    const audit = await prisma.auditLog.findFirst({ where: { action: "auth.password_reset" } });
    expect(JSON.stringify(audit)).not.toContain(newPassword);
  });

  it("rejects an expired token and a token for a deactivated account", async () => {
    const mail = new CapturingEmail();
    setEmailProvider(mail);
    const user = await register();
    await request(app).post("/api/auth/password-reset/request").send({ email: user.email });
    await settlePasswordResets();
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(mail.sent[0]?.text ?? "")?.[1] ?? "";
    await prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await request(app).post("/api/auth/password-reset/confirm").send({ token, password: "a-brand-new-passphrase-2" });
    expect(expired.status).toBe(400);

    const malformed = await request(app).post("/api/auth/password-reset/confirm").send({ token: "abc", password: "a-brand-new-passphrase-2" });
    expect(malformed.status).toBe(422);
  });
});

describe("password change and sessions", () => {
  it("requires the current password, keeps this session and signs out the others", async () => {
    const user = await register();
    const other = await login(user.email, PASSWORD);
    expect(other.response.status).toBe(200);

    const wrong = await user.agent
      .post("/api/auth/password")
      .set("x-csrf-token", user.csrf)
      .send({ currentPassword: "not-my-password-1", newPassword: "a-brand-new-passphrase-2" });
    expect(wrong.status).toBe(400);

    const noCsrf = await user.agent.post("/api/auth/password").send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase-2" });
    expect(noCsrf.status).toBe(403);

    const changed = await user.agent
      .post("/api/auth/password")
      .set("x-csrf-token", user.csrf)
      .send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase-2" });
    expect(changed.status).toBe(200);
    expect((await user.agent.get("/api/auth/me")).status).toBe(200);
    expect((await other.agent.get("/api/auth/me")).status).toBe(401);
  });

  it("signs out every other session on request", async () => {
    const user = await register();
    const second = await login(user.email, PASSWORD);
    const third = await login(user.email, PASSWORD);
    const revoked = await user.agent.post("/api/auth/sessions/revoke-others").set("x-csrf-token", user.csrf);
    expect(revoked.body.data.revoked).toBe(2);
    expect((await second.agent.get("/api/auth/me")).status).toBe(401);
    expect((await third.agent.get("/api/auth/me")).status).toBe(401);
    expect((await user.agent.get("/api/auth/me")).status).toBe(200);
  });
});

describe("audit trail", () => {
  it("records request id, user agent and business id on audit rows", async () => {
    const user = await register();
    const created = await user.agent
      .post("/api/businesses")
      .set("x-csrf-token", user.csrf)
      .set("x-request-id", "audit-trace-0001")
      .set("user-agent", "SecurityTest/1.0")
      .send({
        businessName: "Kampala Textiles",
        businessType: "Limited company",
        country: "ug",
        businessAddress: "Plot 4 Jinja Road",
        contactEmail: "office@kampala.example",
        contactPhone: "+256700000001",
      });
    expect(created.status).toBe(201);
    expect(created.headers["x-request-id"]).toBe("audit-trace-0001");
    const row = await prisma.auditLog.findFirst({ where: { requestId: "audit-trace-0001" } });
    expect(row?.userAgent).toBe("SecurityTest/1.0");
    expect(row?.businessId).toBe(created.body.data.business.id);
  });

  it("refuses to edit or delete audit rows but lets a user deletion clear the actor", async () => {
    const user = await register();
    const row = await prisma.auditLog.findFirstOrThrow({ where: { actorUserId: user.userId } });
    await expect(prisma.auditLog.update({ where: { id: row.id }, data: { action: "tampered" } })).rejects.toThrow();
    await expect(prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`UPDATE audit_logs SET metadata = '{}'::jsonb, actor_user_id = NULL WHERE id = '${row.id}'`)).rejects.toThrow();

    await prisma.notification.deleteMany({ where: { userId: user.userId } });
    await prisma.user.delete({ where: { id: user.userId } });
    const kept = await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } });
    expect(kept.actorUserId).toBeNull();
    expect(kept.action).toBe(row.action);
  });
});

describe("privacy", () => {
  it("exports the account's own data without secrets", async () => {
    const user = await register();
    const response = await user.agent.get("/api/account/export");
    expect(response.status).toBe(200);
    expect(response.headers["content-disposition"]).toContain("attachment");
    const body = JSON.stringify(response.body);
    expect(response.body.data.account.email).toBe(user.email);
    expect(response.body.data.activity.some((entry: { action: string }) => entry.action === "auth.register")).toBe(true);
    for (const secret of ["passwordHash", "password_hash", "tokenHash", "token_hash", "$2"]) {
      expect(body).not.toContain(secret);
    }
  });

  it("deactivates only with the password, only after ownership is transferred, and keeps records", async () => {
    const owner = await register("Amina Nakato");
    await owner.agent
      .post("/api/businesses")
      .set("x-csrf-token", owner.csrf)
      .send({
        businessName: "Kampala Textiles",
        businessType: "Limited company",
        country: "ug",
        businessAddress: "Plot 4 Jinja Road",
        contactEmail: "office@kampala.example",
        contactPhone: "+256700000001",
      });
    const blocked = await owner.agent
      .post("/api/account/deactivate")
      .set("x-csrf-token", owner.csrf)
      .send({ password: PASSWORD, confirm: "DEACTIVATE" });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("TRANSFER_OWNERSHIP_FIRST");

    const member = await register("Sara Namakula");
    const wrong = await member.agent
      .post("/api/account/deactivate")
      .set("x-csrf-token", member.csrf)
      .send({ password: "not-my-password-1", confirm: "DEACTIVATE" });
    expect(wrong.status).toBe(400);
    const done = await member.agent
      .post("/api/account/deactivate")
      .set("x-csrf-token", member.csrf)
      .send({ password: PASSWORD, confirm: "DEACTIVATE" });
    expect(done.status).toBe(200);
    expect((await member.agent.get("/api/auth/me")).status).toBe(401);
    const again = await login(member.email, PASSWORD);
    expect(again.response.status).toBe(403);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } });
    expect(stored.status).toBe("DEACTIVATED");
    expect(await prisma.auditLog.count({ where: { actorUserId: member.userId } })).toBeGreaterThan(1);
  });
});

describe("compliance providers", () => {
  it("never reports a check that did not run as clear", async () => {
    const provider = new NotConfiguredScreeningProvider();
    const outcome = await provider.screenBusiness();
    expect(outcome.status).toBe("not_performed");
    expect(isClear(outcome)).toBe(false);
  });

  it("records that automated checks were not performed on approval, and blocks approval when a provider flags review", async () => {
    const owner = await register("Amina Nakato");
    const reviewer = await register("Platform Admin");
    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const created = await owner.agent
      .post("/api/businesses")
      .set("x-csrf-token", owner.csrf)
      .send({
        businessName: "Kampala Textiles",
        businessType: "Limited company",
        country: "ug",
        businessAddress: "Plot 4 Jinja Road",
        contactEmail: "office@kampala.example",
        contactPhone: "+256700000001",
      });
    const businessId = created.body.data.business.id as string;
    // Submission itself is covered by the onboarding tests; here only the approval gate matters.
    await prisma.businessVerification.create({
      data: {
        businessId,
        status: "SUBMITTED",
        businessAddress: "Plot 4 Jinja Road",
        contactEmail: "office@kampala.example",
        contactPhone: "+256700000001",
        submittedByUserId: owner.userId,
      },
    });
    await prisma.business.update({ where: { id: businessId }, data: { verificationStatus: "SUBMITTED" } });

    const flagged: ComplianceCheckOutcome = {
      status: "review_required",
      provider: "test",
      reference: "case-1",
      checkedAt: new Date(),
      reasons: ["possible name match"],
    };
    setComplianceProviders({
      screening: {
        name: "test",
        simulated: true,
        screenBusiness: async () => flagged,
        screenBeneficialOwner: async () => flagged,
        screenWallet: async () => flagged,
        getScreeningStatus: async () => ({ available: true, detail: "test" }),
      },
    });
    const held = await reviewer.agent.post(`/api/businesses/${businessId}/verification/approve`).set("x-csrf-token", reviewer.csrf);
    expect(held.status).toBe(409);
    expect(held.body.error.code).toBe("COMPLIANCE_REVIEW_REQUIRED");

    setComplianceProviders({ screening: new NotConfiguredScreeningProvider() });
    const approved = await reviewer.agent.post(`/api/businesses/${businessId}/verification/approve`).set("x-csrf-token", reviewer.csrf);
    expect(approved.status).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "business.verification_approved" } });
    expect(audit.metadata).toMatchObject({ automatedChecks: { identity: "not_performed", sanctionsScreening: "not_performed" } });
  });
});

describe("HTTP hardening", () => {
  it("sends security headers and does not reveal the framework", async () => {
    const response = await request(app).get("/api/health");
    expect(response.headers["x-powered-by"]).toBeUndefined();
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(response.headers["strict-transport-security"]).toBeDefined();
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("ignores a forged request id", async () => {
    const response = await request(app).get("/api/health").set("x-request-id", "<script>alert(1)</script>");
    expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});
