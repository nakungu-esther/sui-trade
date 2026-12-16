import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../lib/prisma";
import { addMember, createBusiness, createInvoice, createUser } from "../../test/fixtures";
import { resetDatabase } from "../../test/reset-database";
import { processNotificationQueue, retryDelayMs, sendEmail } from "./delivery";
import {
  EmailProviderError,
  LogEmailProvider,
  ResendEmailProvider,
  setEmailProvider,
  type EmailMessage,
  type EmailProvider,
  type EmailSendResult,
} from "./email/provider";
import { notificationHandlers } from "./events";
import { createNotification } from "./notification.service";
import { EMAIL_QUEUE, emailJobOptions } from "./queue";
import { emailProcessor } from "./workers";

class ScriptedProvider implements EmailProvider {
  readonly name = "scripted";
  readonly sent: EmailMessage[] = [];
  calls = 0;

  constructor(private readonly script: Array<"ok" | "transient" | "permanent">) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const step = this.script[Math.min(this.calls, this.script.length - 1)];
    this.calls += 1;
    if (step === "transient") throw new EmailProviderError("Email provider returned HTTP 503", true);
    if (step === "permanent") throw new EmailProviderError("Email provider returned HTTP 422", false);
    this.sent.push(message);
    return { outcome: "sent", providerReference: `ref-${this.calls}` };
  }
}

async function queuedDelivery(options: { inApp?: boolean; status?: "ACTIVE" | "SUSPENDED" } = {}) {
  const user = await createUser("Amina Nakato", options.status);
  const business = await createBusiness(user.id);
  const invoice = await createInvoice(business.id, { invoiceNumber: "INV-7001" });
  const result = await createNotification({
    userId: user.id,
    type: "invoice.issued",
    eventKey: `invoice.issued:${invoice.id}`,
    businessId: business.id,
    referenceType: "invoice",
    referenceId: invoice.id,
    title: "Invoice INV-7001 issued",
    message: "INV-7001 for David Okello (30.25 USD) is due on 31 Dec 2026.",
    inApp: options.inApp ?? true,
    email: true,
  });
  const deliveryId = result.emailDeliveryIds[0];
  if (!deliveryId) throw new Error("no delivery");
  return { user, business, invoice, deliveryId };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("email delivery", () => {
  it("sends through the provider and records the provider reference without sensitive data", async () => {
    const provider = new ScriptedProvider(["ok"]);
    setEmailProvider(provider);
    const { deliveryId, user, invoice } = await queuedDelivery();

    expect(await sendEmail(deliveryId)).toBe("sent");
    const row = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(row).toMatchObject({ status: "SENT", providerReference: "ref-1", attemptCount: 1, provider: "scripted", lockedUntil: null });

    const message = provider.sent[0];
    expect(message?.to).toBe(user.email);
    expect(message?.subject).toBe("Invoice INV-7001 issued");
    expect(message?.idempotencyKey).toBe(deliveryId);
    expect(message?.text).toContain(`/invoices/${invoice.id}`);
    for (const secret of ["30.25", "david@buyer.example", "David Okello", "USD"]) {
      expect(message?.text).not.toContain(secret);
      expect(message?.html).not.toContain(secret);
    }
    // A second call does nothing: the row is no longer queued.
    expect(await sendEmail(deliveryId)).toBe("not_claimed");
    expect(provider.calls).toBe(1);
  });

  it("logs instead of sending when no provider is configured, and never marks the email sent", async () => {
    setEmailProvider(new LogEmailProvider());
    const { deliveryId } = await queuedDelivery({ inApp: false });
    expect(await sendEmail(deliveryId)).toBe("skipped");
    const row = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId }, include: { notification: true } });
    expect(row.status).toBe("SKIPPED");
    expect(row.provider).toBe("log");
    expect(row.failureReason).toContain("not sent");
    expect(row.providerReference).toBeNull();
    expect(row.notification.status).toBe("FAILED");
  });

  it("retries transient failures with exponential backoff, then succeeds", async () => {
    const provider = new ScriptedProvider(["transient", "transient", "ok"]);
    setEmailProvider(provider);
    const { deliveryId } = await queuedDelivery({ inApp: false });
    const base = 1_000;
    const start = new Date("2026-12-16T08:00:00.000Z");
    await prisma.notificationDelivery.update({ where: { id: deliveryId }, data: { nextAttemptAt: start } });

    expect(await processNotificationQueue({ now: start, retryBaseMs: base })).toMatchObject({ retry: 1 });
    let row = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(row.status).toBe("QUEUED");
    expect(row.attemptCount).toBe(1);
    expect(row.failureReason).toContain("503");
    expect(row.nextAttemptAt.getTime()).toBe(start.getTime() + base);

    // Not due yet: nothing happens.
    expect(await processNotificationQueue({ now: new Date(start.getTime() + base - 1), retryBaseMs: base })).toMatchObject({ retry: 0, sent: 0 });

    const second = new Date(start.getTime() + base);
    expect(await processNotificationQueue({ now: second, retryBaseMs: base })).toMatchObject({ retry: 1 });
    row = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(row.nextAttemptAt.getTime()).toBe(second.getTime() + 2 * base);

    expect(await processNotificationQueue({ now: new Date(second.getTime() + 2 * base), retryBaseMs: base })).toMatchObject({ sent: 1 });
    const done = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId }, include: { notification: true } });
    expect(done.status).toBe("SENT");
    expect(done.attemptCount).toBe(3);
    expect(done.failureReason).toBeNull();
    expect(done.notification.status).toBe("DELIVERED");
  });

  it("fails at once on a permanent error, and after the last attempt on transient ones", async () => {
    setEmailProvider(new ScriptedProvider(["permanent"]));
    const first = await queuedDelivery();
    expect(await sendEmail(first.deliveryId)).toBe("failed");
    expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: first.deliveryId } })).attemptCount).toBe(1);

    await resetDatabase();
    setEmailProvider(new ScriptedProvider(["transient"]));
    const second = await queuedDelivery();
    const outcomes = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      outcomes.push(await sendEmail(second.deliveryId, { maxAttempts: 3 }));
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"]);
    const row = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: second.deliveryId } });
    expect(row).toMatchObject({ status: "FAILED", attemptCount: 3 });
  });

  it("lets only one worker send a delivery", async () => {
    const provider = new ScriptedProvider(["ok"]);
    setEmailProvider(provider);
    const { deliveryId } = await queuedDelivery();
    const outcomes = await Promise.all([sendEmail(deliveryId), sendEmail(deliveryId), sendEmail(deliveryId)]);
    expect(outcomes.filter((outcome) => outcome === "sent")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "not_claimed")).toHaveLength(2);
    expect(provider.calls).toBe(1);
  });

  it("does not email a suspended account", async () => {
    const provider = new ScriptedProvider(["ok"]);
    setEmailProvider(provider);
    const { deliveryId } = await queuedDelivery({ status: "SUSPENDED" });
    expect(await sendEmail(deliveryId)).toBe("skipped");
    expect(provider.calls).toBe(0);
  });

  it("computes capped exponential backoff", () => {
    expect([1, 2, 3, 4].map((attempt) => retryDelayMs(attempt, 30_000))).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(retryDelayMs(30, 30_000)).toBe(6 * 60 * 60 * 1000);
  });
});

describe("Resend provider", () => {
  const message: EmailMessage = { to: "a@example.com", subject: "s", text: "t", html: "<p>t</p>", idempotencyKey: "key-1" };

  function providerWith(response: () => Promise<Response>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return response();
    }) as unknown as typeof fetch;
    return { calls, provider: new ResendEmailProvider({ apiKey: "re_test_key", apiUrl: "https://email.test/send", from: "SuiTrade <x@y.z>" }, fake) };
  }

  it("sends with the key and idempotency header and returns the message id", async () => {
    const { calls, provider } = providerWith(async () => new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }));
    expect(await provider.send(message)).toEqual({ outcome: "sent", providerReference: "msg_1" });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_test_key");
    expect(headers["idempotency-key"]).toBe("key-1");
  });

  it("treats 429, 5xx, and network errors as transient and 4xx as permanent", async () => {
    for (const [status, transient] of [[429, true], [503, true], [422, false], [401, false]] as const) {
      const { provider } = providerWith(async () => new Response("{}", { status }));
      const error = await provider.send(message).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(EmailProviderError);
      expect((error as EmailProviderError).transient).toBe(transient);
    }
    const { provider } = providerWith(async () => {
      throw new TypeError("fetch failed");
    });
    const error = (await provider.send(message).catch((caught: unknown) => caught)) as EmailProviderError;
    expect(error.transient).toBe(true);
    expect(error.message).not.toContain("re_test_key");
  });
});

const redisUrl = "redis://localhost:6379";
async function redisAvailable(): Promise<boolean> {
  const probe = new Redis(redisUrl, { lazyConnect: true, connectTimeout: 500, maxRetriesPerRequest: 0, retryStrategy: () => null });
  probe.on("error", () => undefined);
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}
const hasRedis = await redisAvailable();

describe.skipIf(!hasRedis)("BullMQ email queue (needs Redis on localhost:6379)", () => {
  it("retries a transient failure through BullMQ backoff and sends exactly once", async () => {
    const provider = new ScriptedProvider(["transient", "transient", "ok"]);
    setEmailProvider(provider);
    const { deliveryId } = await queuedDelivery();
    const prefix = `test-${randomUUID().slice(0, 8)}`;
    const connection = () => new Redis(redisUrl, { maxRetriesPerRequest: null });
    const queue = new Queue(EMAIL_QUEUE, { connection: connection(), prefix });
    const worker = new Worker(EMAIL_QUEUE, emailProcessor({ retryBaseMs: 20 }), { connection: connection(), prefix });
    try {
      const options = emailJobOptions(deliveryId, { backoffMs: 20 });
      await queue.add("send", { deliveryId }, options);
      // The same delivery enqueued twice is one job.
      await queue.add("send", { deliveryId }, options);
      const deadline = Date.now() + 10_000;
      let status = "QUEUED";
      while (Date.now() < deadline && status !== "SENT") {
        await new Promise((resolve) => setTimeout(resolve, 50));
        status = (await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).status;
      }
      expect(status).toBe("SENT");
      // The row turns SENT inside the processor, a moment before BullMQ records the job as completed.
      let state = "";
      while (Date.now() < deadline && state !== "completed") {
        state = (await queue.getJobState(deliveryId)) as string;
        if (state !== "completed") await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(state).toBe("completed");
      const job = await queue.getJob(deliveryId);
      expect(job?.attemptsMade).toBe(3);
      expect(provider.sent).toHaveLength(1);
      expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).attemptCount).toBe(3);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});

describe("notification events do not block business actions", () => {
  it("swallows handler errors in fire-and-forget emitters", async () => {
    const { notificationEvents, drainNotificationEvents } = await import("./events");
    notificationEvents.invoiceIssued("00000000-0000-0000-0000-000000000000");
    notificationEvents.paymentVerified("not-a-uuid");
    await expect(drainNotificationEvents()).resolves.toBeUndefined();
    expect(await prisma.notification.count()).toBe(0);
  });

  it("queues email for members without sending inside the event", async () => {
    const provider = new ScriptedProvider(["ok"]);
    setEmailProvider(provider);
    const owner = await createUser("Owner One");
    const business = await createBusiness(owner.id);
    const admin = await createUser("Admin Two");
    await addMember(business.id, admin.id, "ADMINISTRATOR");
    const invoice = await createInvoice(business.id);
    const result = await notificationHandlers.invoiceIssued(invoice.id);
    expect(result?.created).toBe(2);
    expect(result?.emailDeliveryIds).toHaveLength(2);
    expect(provider.calls).toBe(0);
    expect(await processNotificationQueue()).toMatchObject({ sent: 2 });
  });
});
