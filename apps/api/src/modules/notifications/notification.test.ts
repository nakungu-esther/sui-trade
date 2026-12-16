import express from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { prisma } from "../../lib/prisma";
import { addMember, createUser, notificationsFor, registerAgent } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { drainNotificationEvents, notificationHandlers } from "./events";

const app = createApp();

async function businessWithTeam() {
  const owner = await registerAgent(app, "Amina Nakato");
  const finance = await registerAgent(app, "Sara Finance");
  const buyer = await registerAgent(app, "Ben Buyer");
  const outsider = await registerAgent(app, "Olga Outsider");
  const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send({
    businessName: "Nakato Exports",
    businessType: "Limited company",
    country: "UG",
    businessAddress: "Plot 12 Kampala Road",
    contactEmail: "office@nakato.example",
    contactPhone: "+256700000000",
  });
  const businessId = created.body.data.business.id as string;
  await addMember(businessId, finance.userId, "FINANCE_OFFICER");
  await addMember(businessId, buyer.userId, "BUYER");
  return { owner, finance, buyer, outsider, businessId };
}

async function issueInvoice(team: Awaited<ReturnType<typeof businessWithTeam>>, invoiceNumber = "INV-1001") {
  const created = await team.owner.agent.post("/api/invoices").set("x-csrf-token", team.owner.csrf).send({
    businessId: team.businessId,
    invoiceNumber,
    buyerName: "David Okello",
    buyerEmail: "david@buyer.example",
    buyerCountry: "KE",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "USD",
    items: [{ description: "Coffee", quantity: "2", unitPrice: "15.00" }],
    tax: "0.25",
    discount: "0.00",
  });
  expect(created.status).toBe(201);
  const invoiceId = created.body.data.invoice.id as string;
  const issued = await team.owner.agent.post(`/api/invoices/${invoiceId}/issue`).set("x-csrf-token", team.owner.csrf);
  expect(issued.status).toBe(200);
  await drainNotificationEvents();
  return invoiceId;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("notification creation", () => {
  it("notifies members who can view invoices when an invoice is issued, and nobody else", async () => {
    const team = await businessWithTeam();
    const invoiceId = await issueInvoice(team);

    const ownerRows = (await notificationsFor(team.owner.userId)).filter((row) => row.type === "invoice.issued");
    const financeRows = (await notificationsFor(team.finance.userId)).filter((row) => row.type === "invoice.issued");
    expect(ownerRows).toHaveLength(1);
    expect(financeRows).toHaveLength(1);
    expect(ownerRows[0]?.referenceId).toBe(invoiceId);
    expect(ownerRows[0]?.businessId).toBe(team.businessId);
    expect(ownerRows[0]?.message).toContain("30.25 USD");
    // Email is queued in the database, not sent inside the request.
    expect(ownerRows[0]?.deliveries).toHaveLength(1);
    expect(ownerRows[0]?.deliveries[0]?.status).toBe("QUEUED");

    expect((await notificationsFor(team.buyer.userId)).filter((row) => row.type === "invoice.issued")).toHaveLength(0);
    expect((await notificationsFor(team.outsider.userId)).filter((row) => row.type === "invoice.issued")).toHaveLength(0);

    const list = await team.owner.agent.get("/api/notifications?type=invoice.issued");
    expect(list.status).toBe(200);
    expect(list.body.data.notifications[0].link).toBe(`/invoices/${invoiceId}`);
    expect(list.body.data.notifications[0].category).toBe("invoice");
    expect(list.body.data.notifications[0].businessName).toBe("Nakato Exports");
  });

  it("creates one notification per user for the same event, even when it is raised concurrently", async () => {
    const team = await businessWithTeam();
    const invoiceId = await issueInvoice(team);
    await Promise.all([
      notificationHandlers.invoiceIssued(invoiceId),
      notificationHandlers.invoiceIssued(invoiceId),
      notificationHandlers.invoiceIssued(invoiceId),
    ]);
    const rows = await prisma.notification.findMany({ where: { type: "invoice.issued" } });
    expect(rows).toHaveLength(2);
    expect(await prisma.notificationDelivery.count()).toBe(2);
  });

  it("notifies on cancellation and refuses to announce an issue that did not happen", async () => {
    const team = await businessWithTeam();
    const invoiceId = await issueInvoice(team);
    await team.owner.agent.post(`/api/invoices/${invoiceId}/cancel`).set("x-csrf-token", team.owner.csrf);
    await drainNotificationEvents();
    expect(await prisma.notification.count({ where: { type: "invoice.cancelled" } })).toBe(2);

    const draft = await prisma.invoice.create({
      data: {
        businessId: team.businessId,
        invoiceNumber: "INV-DRAFT",
        buyerName: "X",
        buyerEmail: "x@example.com",
        buyerCountry: "KE",
        issueDate: new Date("2026-12-01"),
        currency: "USD",
        currencyDecimals: 2,
        subtotalMinor: BigInt(100),
        totalMinor: BigInt(100),
        dueAt: new Date("2026-12-31T23:59:59Z"),
        publicTokenHash: "draft-token-hash",
      },
    });
    expect(await notificationHandlers.invoiceIssued(draft.id)).toBeNull();
    expect(await notificationHandlers.invoiceCancelled(draft.id)).toBeNull();
  });
});

describe("notification API", () => {
  it("returns only the caller's notifications and tracks read state", async () => {
    const team = await businessWithTeam();
    await issueInvoice(team, "INV-1");
    await issueInvoice(team, "INV-2");

    const count = await team.owner.agent.get("/api/notifications/unread-count");
    // account.created plus two issued invoices.
    expect(count.body.data.unreadCount).toBe(3);

    const list = await team.owner.agent.get("/api/notifications?limit=2&page=1");
    expect(list.body.data.total).toBe(3);
    expect(list.body.data.notifications).toHaveLength(2);
    const page2 = await team.owner.agent.get("/api/notifications?limit=2&page=2");
    expect(page2.body.data.notifications).toHaveLength(1);

    const outsiderList = await team.outsider.agent.get("/api/notifications");
    expect(outsiderList.body.data.notifications.map((row: { type: string }) => row.type)).toEqual(["account.created"]);

    const target = list.body.data.notifications[0].id as string;
    // Another user cannot read or acknowledge it, and learns nothing about whether it exists.
    const stolen = await team.outsider.agent.patch(`/api/notifications/${target}/read`).set("x-csrf-token", team.outsider.csrf);
    expect(stolen.status).toBe(404);
    expect((await prisma.notification.findUnique({ where: { id: target } }))?.readAt).toBeNull();

    const noCsrf = await team.owner.agent.patch(`/api/notifications/${target}/read`);
    expect(noCsrf.status).toBe(403);

    const read = await team.owner.agent.patch(`/api/notifications/${target}/read`).set("x-csrf-token", team.owner.csrf);
    expect(read.status).toBe(200);
    expect(read.body.data.notification.read).toBe(true);
    expect(read.body.data.unreadCount).toBe(2);
    const again = await team.owner.agent.patch(`/api/notifications/${target}/read`).set("x-csrf-token", team.owner.csrf);
    expect(again.body.data.notification.readAt).toBe(read.body.data.notification.readAt);

    expect((await team.owner.agent.get("/api/notifications?read=true")).body.data.total).toBe(1);
    expect((await team.owner.agent.get("/api/notifications?read=false")).body.data.total).toBe(2);
    expect((await team.owner.agent.get("/api/notifications?category=account")).body.data.total).toBe(1);

    const all = await team.owner.agent.patch("/api/notifications/read-all").set("x-csrf-token", team.owner.csrf).send({});
    expect(all.body.data).toEqual({ updated: 2, unreadCount: 0 });
    // The finance officer's copies are untouched.
    expect((await team.finance.agent.get("/api/notifications/unread-count")).body.data.unreadCount).toBe(3);
  });

  it("validates input and offers no way to create a notification", async () => {
    const team = await businessWithTeam();
    expect((await team.owner.agent.get("/api/notifications?type=payment.anything")).status).toBe(422);
    expect((await team.owner.agent.get("/api/notifications?limit=500")).status).toBe(422);
    expect((await team.owner.agent.get("/api/notifications?read=yes")).status).toBe(422);
    expect((await team.owner.agent.get("/api/notifications?unknown=1")).status).toBe(200);
    expect((await team.owner.agent.patch("/api/notifications/not-a-uuid/read").set("x-csrf-token", team.owner.csrf)).status).toBe(404);
    const extra = await team.owner.agent
      .patch("/api/notifications/read-all")
      .set("x-csrf-token", team.owner.csrf)
      .send({ userId: team.finance.userId });
    expect(extra.status).toBe(422);
    const create = await team.owner.agent
      .post("/api/notifications")
      .set("x-csrf-token", team.owner.csrf)
      .send({ type: "payment.received", title: "Fake", message: "Fake" });
    expect(create.status).toBe(404);
    expect((await request(app).get("/api/notifications")).status).toBe(401);
    expect((await request(app).get("/api/notifications/unread-count")).status).toBe(401);
  });

  it("hides a business's notifications once the user leaves it, but keeps the removal notice", async () => {
    const team = await businessWithTeam();
    await issueInvoice(team);
    expect((await team.finance.agent.get("/api/notifications?type=invoice.issued")).body.data.total).toBe(1);

    const member = await prisma.businessMember.findFirstOrThrow({ where: { businessId: team.businessId, userId: team.finance.userId } });
    const removed = await team.owner.agent
      .delete(`/api/businesses/${team.businessId}/members/${member.id}`)
      .set("x-csrf-token", team.owner.csrf);
    expect(removed.status).toBe(200);
    await drainNotificationEvents();

    const list = await team.finance.agent.get("/api/notifications");
    const types = list.body.data.notifications.map((row: { type: string }) => row.type);
    expect(types).not.toContain("invoice.issued");
    expect(types).toContain("security.member_removed");
    const notice = list.body.data.notifications.find((row: { type: string }) => row.type === "security.member_removed");
    expect(notice.link).toBeNull();
    expect((await team.finance.agent.get(`/api/notifications?businessId=${team.businessId}`)).status).toBe(403);
  });
});

describe("notification preferences", () => {
  it("returns defaults, validates changes, and applies them to new notifications", async () => {
    const team = await businessWithTeam();
    const defaults = await team.finance.agent.get("/api/notification-preferences");
    expect(defaults.body.data.preferences).toMatchObject({ emailEnabled: true, inAppEnabled: true, invoiceAlerts: true, timezone: "UTC" });

    const bad = [
      { timezone: "Mars/Olympus" },
      {},
      { invoiceAlerts: "no" },
      { securityAlerts: false, userId: team.owner.userId },
    ];
    for (const body of bad) {
      const response = await team.finance.agent.patch("/api/notification-preferences").set("x-csrf-token", team.finance.csrf).send(body);
      expect(response.status).toBe(422);
    }
    expect((await team.finance.agent.patch("/api/notification-preferences").send({ timezone: "UTC" })).status).toBe(403);

    const off = await team.finance.agent
      .patch("/api/notification-preferences")
      .set("x-csrf-token", team.finance.csrf)
      .send({ invoiceAlerts: false, timezone: "Africa/Kampala" });
    expect(off.status).toBe(200);
    expect(off.body.data.preferences).toMatchObject({ invoiceAlerts: false, timezone: "Africa/Kampala", paymentAlerts: true });

    await team.owner.agent
      .patch("/api/notification-preferences")
      .set("x-csrf-token", team.owner.csrf)
      .send({ inAppEnabled: false });

    await issueInvoice(team);
    expect((await notificationsFor(team.finance.userId)).filter((row) => row.type === "invoice.issued")).toHaveLength(0);
    // In-app off and email on: the row exists for the email, but is not shown in the feed.
    const ownerRows = (await notificationsFor(team.owner.userId)).filter((row) => row.type === "invoice.issued");
    expect(ownerRows).toHaveLength(1);
    expect(ownerRows[0]?.channel).toBe("EMAIL");
    expect(ownerRows[0]?.status).toBe("PENDING");
    expect(ownerRows[0]?.deliveries).toHaveLength(1);
    expect((await team.owner.agent.get("/api/notifications?type=invoice.issued")).body.data.total).toBe(0);
  });

  it("does not email a user who turned email off", async () => {
    const team = await businessWithTeam();
    await team.owner.agent.patch("/api/notification-preferences").set("x-csrf-token", team.owner.csrf).send({ emailEnabled: false });
    await issueInvoice(team);
    const rows = (await notificationsFor(team.owner.userId)).filter((row) => row.type === "invoice.issued");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.channel).toBe("IN_APP");
    expect(rows[0]?.deliveries).toHaveLength(0);
  });

  it("skips suspended accounts", async () => {
    const owner = await createUser("Amina Owner");
    const suspended = await createUser("Sam Suspended", "SUSPENDED");
    const business = await prisma.business.create({
      data: {
        ownerId: owner.id,
        businessName: "Acme",
        legalName: "Acme",
        country: "UG",
        businessType: "Ltd",
        members: { create: [{ userId: owner.id, role: "OWNER" }, { userId: suspended.id, role: "ADMINISTRATOR" }] },
      },
    });
    const { notifyBusinessMembers } = await import("./notification.service");
    const result = await notifyBusinessMembers(business.id, "invoice:view", {
      type: "invoice.issued",
      eventKey: "test:1",
      content: { title: "t", message: "m" },
    });
    expect(result.created).toBe(1);
    expect(await prisma.notification.count({ where: { userId: suspended.id } })).toBe(0);
  });
});

describe("security notifications", () => {
  it("alerts on a sign-in from a new device, not from a known one", async () => {
    const user = await registerAgent(app, "Amina Nakato", "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0");
    const login = (userAgent: string) =>
      request(app).post("/api/auth/login").set("user-agent", userAgent).send({ email: user.account.email, password: user.account.password });

    expect((await login("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0")).status).toBe(200);
    await drainNotificationEvents();
    expect(await prisma.notification.count({ where: { userId: user.userId, type: "security.new_sign_in" } })).toBe(0);

    expect((await login("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1")).status).toBe(200);
    await drainNotificationEvents();
    const alerts = await notificationsFor(user.userId);
    const alert = alerts.find((row) => row.type === "security.new_sign_in");
    expect(alert?.message).toContain("Safari on iOS");
    expect(alert?.deliveries).toHaveLength(1);
  });

  it("alerts owners and administrators when a wallet is added, but not finance officers", async () => {
    const team = await businessWithTeam();
    const added = await team.owner.agent
      .post(`/api/businesses/${team.businessId}/wallets`)
      .set("x-csrf-token", team.owner.csrf)
      .send({ walletAddress: `0x${"12".repeat(32)}`, network: "testnet" });
    expect(added.status).toBe(201);
    await drainNotificationEvents();
    const ownerAlert = (await notificationsFor(team.owner.userId)).find((row) => row.type === "security.wallet_connected");
    expect(ownerAlert?.message).toContain("…121212");
    expect(ownerAlert?.message).not.toContain(`0x${"12".repeat(32)}`);
    expect((await notificationsFor(team.finance.userId)).some((row) => row.type === "security.wallet_connected")).toBe(false);
    // Verification has not happened, so there is no "verified" notice.
    expect(await notificationHandlers.walletVerified(added.body.data.wallet.id as string, team.owner.userId)).toBeNull();
  });

  it("tells both people when ownership is transferred", async () => {
    const team = await businessWithTeam();
    const finance = await prisma.businessMember.findFirstOrThrow({ where: { businessId: team.businessId, userId: team.finance.userId } });
    const moved = await team.owner.agent
      .post(`/api/businesses/${team.businessId}/transfer-ownership`)
      .set("x-csrf-token", team.owner.csrf)
      .send({ memberId: finance.id });
    expect(moved.status).toBe(200);
    await drainNotificationEvents();
    const toNew = (await notificationsFor(team.finance.userId)).find((row) => row.type === "security.ownership_transferred");
    const toOld = (await notificationsFor(team.owner.userId)).find((row) => row.type === "security.ownership_transferred");
    expect(toNew?.message).toContain("to you");
    expect(toOld?.message).toContain("Your role is now Administrator");
  });
});

describe("rate limiting", () => {
  it("limits sensitive actions per user", async () => {
    const tiny = express();
    tiny.use((req, _res, next) => {
      req.user = {
        id: req.header("x-user") ?? "anon",
        fullName: "T",
        email: "t@example.com",
        status: "ACTIVE",
        platformRole: "USER",
        emailVerified: true,
        createdAt: new Date().toISOString(),
      };
      next();
    });
    tiny.post("/act", sensitiveActionLimiter({ limit: 2, windowMs: 60_000 }), (_req, res) => {
      res.json({ ok: true });
    });
    expect((await request(tiny).post("/act").set("x-user", "a")).status).toBe(200);
    expect((await request(tiny).post("/act").set("x-user", "a")).status).toBe(200);
    const limited = await request(tiny).post("/act").set("x-user", "a");
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect((await request(tiny).post("/act").set("x-user", "b")).status).toBe(200);
  });
});
