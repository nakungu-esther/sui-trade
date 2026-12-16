import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";
import { invoiceDueSoon, invoiceOverdue, notificationHandlers, paymentIntentExpiring } from "./events";

const BATCH = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReminderSummary = { candidates: number; alreadySent: number; notified: number };

/** Event keys that already exist for any user, so the job does not reload invoices it has handled. */
async function existingKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await prisma.notification.findMany({
    where: { eventKey: { in: keys } },
    select: { eventKey: true },
    distinct: ["eventKey"],
  });
  return new Set(rows.map((row) => row.eventKey));
}

async function inBatches<T extends { id: string }>(
  load: (cursor: string | undefined) => Promise<T[]>,
  handle: (rows: T[]) => Promise<void>,
): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const rows = await load(cursor);
    if (rows.length === 0) return;
    await handle(rows);
    if (rows.length < BATCH) return;
    cursor = rows.at(-1)?.id;
  }
}

/**
 * Sends "due soon" once per invoice and due date, and "overdue" once per invoice.
 * Running it twice, or on two instances at once, sends nothing extra: the (user, eventKey) unique
 * index rejects duplicates, and invoices that already have the reminder are skipped up front.
 */
export async function runInvoiceReminders(now = new Date()): Promise<{ dueSoon: ReminderSummary; overdue: ReminderSummary }> {
  const dueSoon: ReminderSummary = { candidates: 0, alreadySent: 0, notified: 0 };
  const overdue: ReminderSummary = { candidates: 0, alreadySent: 0, notified: 0 };
  const horizon = new Date(now.getTime() + env.notifications.invoiceDueSoonDays * DAY_MS);
  const lookback = new Date(now.getTime() - env.notifications.invoiceOverdueLookbackDays * DAY_MS);

  await inBatches(
    (cursor) =>
      prisma.invoice.findMany({
        where: { status: { in: ["ISSUED", "PARTIALLY_PAID"] }, dueAt: { gt: now, lte: horizon } },
        select: { id: true, dueAt: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    async (rows) => {
      dueSoon.candidates += rows.length;
      const keyOf = (row: { id: string; dueAt: Date }) => `invoice.due_soon:${row.id}:${row.dueAt.toISOString().slice(0, 10)}`;
      const done = await existingKeys(rows.map(keyOf));
      for (const row of rows) {
        if (done.has(keyOf(row))) {
          dueSoon.alreadySent += 1;
          continue;
        }
        const result = await invoiceDueSoon(row.id);
        dueSoon.notified += result?.created ?? 0;
      }
    },
  );

  await inBatches(
    (cursor) =>
      prisma.invoice.findMany({
        where: { status: { in: ["ISSUED", "PARTIALLY_PAID", "EXPIRED"] }, dueAt: { lte: now, gte: lookback } },
        select: { id: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    async (rows) => {
      overdue.candidates += rows.length;
      const done = await existingKeys(rows.map((row) => `invoice.overdue:${row.id}`));
      for (const row of rows) {
        if (done.has(`invoice.overdue:${row.id}`)) {
          overdue.alreadySent += 1;
          continue;
        }
        const result = await invoiceOverdue(row.id, now);
        overdue.notified += result?.created ?? 0;
      }
    },
  );

  logger.info({ dueSoon, overdue }, "Invoice reminders run");
  return { dueSoon, overdue };
}

/**
 * Warns before an open payment request expires, and catches up on intents the payment module marked
 * EXPIRED in the last two days. This job never changes payment state.
 */
export async function runPaymentIntentReminders(now = new Date()): Promise<{ expiring: ReminderSummary; expired: ReminderSummary }> {
  const expiring: ReminderSummary = { candidates: 0, alreadySent: 0, notified: 0 };
  const expired: ReminderSummary = { candidates: 0, alreadySent: 0, notified: 0 };
  const warnUntil = new Date(now.getTime() + env.notifications.paymentIntentWarningMinutes * 60 * 1000);

  await inBatches(
    (cursor) =>
      prisma.paymentIntent.findMany({
        where: { status: { in: ["CREATED", "PENDING"] }, expiresAt: { gt: now, lte: warnUntil } },
        select: { id: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    async (rows) => {
      expiring.candidates += rows.length;
      const done = await existingKeys(rows.map((row) => `payment_intent.expiring:${row.id}`));
      for (const row of rows) {
        if (done.has(`payment_intent.expiring:${row.id}`)) {
          expiring.alreadySent += 1;
          continue;
        }
        const result = await paymentIntentExpiring(row.id, now);
        expiring.notified += result?.created ?? 0;
      }
    },
  );

  await inBatches(
    (cursor) =>
      prisma.paymentIntent.findMany({
        where: { status: "EXPIRED", updatedAt: { gte: new Date(now.getTime() - 2 * DAY_MS) } },
        select: { id: true },
        orderBy: { id: "asc" },
        take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    async (rows) => {
      expired.candidates += rows.length;
      const done = await existingKeys(rows.map((row) => `payment_intent.expired:${row.id}`));
      for (const row of rows) {
        if (done.has(`payment_intent.expired:${row.id}`)) {
          expired.alreadySent += 1;
          continue;
        }
        const result = await notificationHandlers.paymentIntentExpired(row.id);
        expired.notified += result?.created ?? 0;
      }
    },
  );

  logger.info({ expiring, expired }, "Payment intent reminders run");
  return { expiring, expired };
}
