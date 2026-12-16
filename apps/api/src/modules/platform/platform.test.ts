import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../app";
import { validateAssetInput } from "../../lib/assets";
import { assertPaymentsAvailable, paymentAvailability } from "../../lib/payment-availability";
import { prisma } from "../../lib/prisma";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

async function register(name: string) {
  const agent = request.agent(app);
  const email = `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`;
  const response = await agent.post("/api/auth/register").send({ fullName: name, email, password: "correct-horse-battery-1" });
  return { agent, csrf: response.body.data.csrfToken as string, userId: response.body.data.user.id as string };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("platform status and kill switch", () => {
  it("reports payments as unavailable by default, publicly and read only", async () => {
    const status = await request(app).get("/api/platform/status");
    expect(status.status).toBe(200);
    expect(status.body.data.payments.enabled).toBe(false);
    expect(status.body.data.contract).toBeNull();
    expect(JSON.stringify(status.body)).not.toMatch(/secret|password|DATABASE_URL/i);

    // Query strings and bodies cannot switch anything on.
    const forced = await request(app).get("/api/platform/status?payments=true&PAYMENTS_ENABLED=true");
    expect(forced.body.data.payments.enabled).toBe(false);
    await expect(assertPaymentsAvailable()).rejects.toMatchObject({ status: 503, code: "PAYMENTS_UNAVAILABLE" });
  });

  it("lets only a platform administrator engage or release the kill switch, with a reason, and audits it", async () => {
    const member = await register("Amina Nakato");
    const denied = await member.agent
      .post("/api/platform/payments-kill-switch")
      .set("x-csrf-token", member.csrf)
      .send({ engaged: true, reason: "Testing access control" });
    expect(denied.status).toBe(403);

    const admin = await register("Platform Admin");
    await prisma.user.update({ where: { id: admin.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const noReason = await admin.agent.post("/api/platform/payments-kill-switch").set("x-csrf-token", admin.csrf).send({ engaged: true, reason: "" });
    expect(noReason.status).toBe(422);
    const noCsrf = await admin.agent.post("/api/platform/payments-kill-switch").send({ engaged: true, reason: "Suspicious recipient change" });
    expect(noCsrf.status).toBe(403);

    const engaged = await admin.agent
      .post("/api/platform/payments-kill-switch")
      .set("x-csrf-token", admin.csrf)
      .send({ engaged: true, reason: "Suspicious recipient change" });
    expect(engaged.status).toBe(200);
    expect(engaged.body.data.payments).toMatchObject({ enabled: false, killSwitchEngaged: true, reason: "Payments are paused by the platform operator." });
    expect((await paymentAvailability()).killSwitchEngaged).toBe(true);

    const released = await admin.agent
      .post("/api/platform/payments-kill-switch")
      .set("x-csrf-token", admin.csrf)
      .send({ engaged: false, reason: "Investigation closed" });
    expect(released.body.data.payments.killSwitchEngaged).toBe(false);
    const audits = await prisma.auditLog.findMany({ where: { entityType: "platform_flag" }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => row.action)).toEqual(["platform.payments_kill_switch_engaged", "platform.payments_kill_switch_released"]);
  });
});

describe("asset registry", () => {
  it("validates coin types and requires verification evidence for Mainnet", () => {
    const base = { symbol: "TUSD", coinType: `0x${"ab".repeat(32)}::tusd::TUSD`, network: "testnet", decimals: 6 };
    expect(validateAssetInput(base)).toEqual([]);
    expect(validateAssetInput({ ...base, network: "mainnet" })).toContain(
      "Mainnet assets need a verification reference describing how the issuer and package id were checked",
    );
    expect(validateAssetInput({ ...base, network: "mainnet", verificationReference: "Issuer docs checked 2026-12-16, ticket OPS-12" })).toEqual([]);
    expect(validateAssetInput({ ...base, coinType: "USDC" }).length).toBe(1);
    expect(validateAssetInput({ ...base, decimals: 19 }).length).toBe(1);
  });

  it("refuses to store a Mainnet verification timestamp without a reference", async () => {
    await expect(
      prisma.supportedAsset.create({
        data: { symbol: "XUSD", tokenType: `0x${"cd".repeat(32)}::x::XUSD`, network: "mainnet", decimals: 6, verifiedAt: new Date() },
      }),
    ).rejects.toThrow();
  });
});

describe("startup gates", () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
    vi.resetModules();
  });

  async function loadEnv(overrides: Record<string, string>) {
    vi.resetModules();
    process.env = { ...saved, ...overrides };
    return import("../../config/env");
  }

  it("refuses Mainnet payments without production, mainnet, payments on, an approval reference and contract ids", async () => {
    await expect(loadEnv({ MAINNET_PAYMENTS_ENABLED: "true" })).rejects.toThrow(
      /APP_ENV=production, SUI_NETWORK=mainnet, PAYMENTS_ENABLED=true, MAINNET_APPROVAL_REFERENCE, SUI_PACKAGE_ID and SUI_REGISTRY_ID/,
    );
  });

  it("refuses production without https, secure cookies and a real email provider", async () => {
    await expect(loadEnv({ APP_ENV: "production", NODE_ENV: "production", APP_URL: "http://app.example.com" })).rejects.toThrow("https");
    await expect(
      loadEnv({ APP_ENV: "production", NODE_ENV: "production", APP_URL: "https://app.example.com", COOKIE_SECURE: "false" }),
    ).rejects.toThrow("secure cookies");
    await expect(
      loadEnv({ APP_ENV: "production", NODE_ENV: "production", APP_URL: "https://app.example.com", COOKIE_SECURE: "true", EMAIL_PROVIDER: "log" }),
    ).rejects.toThrow("email provider");
  });

  it("keeps payments off by default", async () => {
    const { env } = await loadEnv({});
    expect(env.paymentsEnabled).toBe(false);
    expect(env.mainnetPaymentsEnabled).toBe(false);
  });
});
