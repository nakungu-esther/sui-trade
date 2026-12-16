import {
  categoryPreferenceKey,
  emailNotificationTypes,
  notificationCategory,
  roleHasPermission,
  typesInCategory,
  type BusinessPermission,
  type NotificationType,
} from "@suitrade/shared";
import type { NotificationItem, NotificationPage, NotificationPreferences } from "@suitrade/types";
import type { MarkAllReadInput, NotificationListQuery, UpdateNotificationPreferencesInput } from "@suitrade/validation";
import type { Prisma } from "../../../generated/prisma/client";
import { AppError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { prisma, type Db } from "../../lib/prisma";
import { getEmailProvider } from "./email/provider";
import { defaultPreferences, toNotificationItem, toPreferences, type ReferenceType } from "./notification.presenter";
import { enqueueEmailDeliveries } from "./queue";


export type Recipient = {
  userId: string;
  fullName: string;
  timezone: string;
};

export type NotificationContent = { title: string; message: string };

export type NotifyInput = {
  type: NotificationType;
  /** Stable id of the event, such as invoice.issued:<invoiceId>. The same key never notifies a user twice. */
  eventKey: string;
  businessId?: string | null;
  referenceType?: ReferenceType | null;
  referenceId?: string | null;
  /** Static content, or a function for content that depends on the recipient, such as their time zone. */
  content: NotificationContent | ((recipient: Recipient) => NotificationContent);
};

/** A fully resolved row to insert. createNotification() is the lowest-level entry point. */
export type PlannedNotification = {
  userId: string;
  type: NotificationType;
  eventKey: string;
  businessId: string | null;
  referenceType: ReferenceType | null;
  referenceId: string | null;
  title: string;
  message: string;
  inApp: boolean;
  email: boolean;
};

export type NotifyResult = { created: number; skipped: number; emailDeliveryIds: string[] };

const MAX_TITLE = 160;
const MAX_MESSAGE = 1000;
const MAX_EVENT_KEY = 200;

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

type PreferenceRow = Omit<NotificationPreferences, "updatedAt">;

/** Decides the channels for one user. Returns null when the user opted out of this notification. */
export function resolveChannels(type: NotificationType, prefs: PreferenceRow): { inApp: boolean; email: boolean } | null {
  const key = categoryPreferenceKey[notificationCategory(type)];
  if (key !== null && !prefs[key]) return null;
  const inApp = prefs.inAppEnabled;
  const email = prefs.emailEnabled && emailNotificationTypes.has(type);
  if (!inApp && !email) return null;
  return { inApp, email };
}

/**
 * Inserts notifications and their email deliveries. Rows whose (userId, eventKey) already exist are skipped,
 * so retries of the same event, and concurrent scheduler runs, cannot notify anyone twice.
 * Pass a transaction client to write inside the caller's transaction; enqueue is then the caller's job.
 */
export async function createNotifications(planned: PlannedNotification[], db?: Db): Promise<NotifyResult> {
  if (planned.length === 0) return { created: 0, skipped: 0, emailDeliveryIds: [] };
  const run = async (tx: Db) => {
    const inserted = await tx.notification.createManyAndReturn({
      data: planned.map((row) => ({
        userId: row.userId,
        businessId: row.businessId,
        type: row.type,
        title: clip(row.title, MAX_TITLE),
        message: clip(row.message, MAX_MESSAGE),
        channel: row.inApp ? "IN_APP" : "EMAIL",
        status: row.inApp ? "DELIVERED" : "PENDING",
        referenceType: row.referenceType,
        referenceId: row.referenceId,
        eventKey: clip(row.eventKey, MAX_EVENT_KEY),
      })),
      skipDuplicates: true,
      select: { id: true, userId: true, eventKey: true },
    });
    const wantsEmail = new Set(planned.filter((row) => row.email).map((row) => `${row.userId}|${clip(row.eventKey, MAX_EVENT_KEY)}`));
    const emailRows = inserted.filter((row) => wantsEmail.has(`${row.userId}|${row.eventKey}`));
    const deliveries = emailRows.length
      ? await tx.notificationDelivery.createManyAndReturn({
          data: emailRows.map((row) => ({
            notificationId: row.id,
            channel: "EMAIL" as const,
            provider: getEmailProvider().name,
          })),
          skipDuplicates: true,
          select: { id: true },
        })
      : [];
    return {
      created: inserted.length,
      skipped: planned.length - inserted.length,
      emailDeliveryIds: deliveries.map((row) => row.id),
    };
  };
  if (db) return run(db);
  const result = await prisma.$transaction(run);
  await enqueueEmailDeliveries(result.emailDeliveryIds);
  return result;
}

export async function createNotification(planned: PlannedNotification, db?: Db): Promise<NotifyResult> {
  return createNotifications([planned], db);
}

async function loadRecipients(userIds: string[]): Promise<Array<Recipient & { prefs: PreferenceRow }>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: unique }, status: "ACTIVE" },
    select: { id: true, fullName: true, notificationPreference: true },
  });
  return users.map((user) => {
    const prefs: PreferenceRow = user.notificationPreference
      ? {
          emailEnabled: user.notificationPreference.emailEnabled,
          inAppEnabled: user.notificationPreference.inAppEnabled,
          paymentAlerts: user.notificationPreference.paymentAlerts,
          invoiceAlerts: user.notificationPreference.invoiceAlerts,
          settlementAlerts: user.notificationPreference.settlementAlerts,
          reconciliationAlerts: user.notificationPreference.reconciliationAlerts,
          securityAlerts: user.notificationPreference.securityAlerts,
          timezone: user.notificationPreference.timezone,
        }
      : defaultPreferences;
    return { userId: user.id, fullName: user.fullName, timezone: prefs.timezone, prefs };
  });
}

/** Notifies specific users, applying each user's preferences. Inactive accounts are skipped. */
export async function notifyUsers(userIds: string[], input: NotifyInput): Promise<NotifyResult> {
  const recipients = await loadRecipients(userIds);
  const planned: PlannedNotification[] = [];
  for (const recipient of recipients) {
    const channels = resolveChannels(input.type, recipient.prefs);
    if (!channels) continue;
    const content = typeof input.content === "function" ? input.content(recipient) : input.content;
    planned.push({
      userId: recipient.userId,
      type: input.type,
      eventKey: input.eventKey,
      businessId: input.businessId ?? null,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      title: content.title,
      message: content.message,
      ...channels,
    });
  }
  const result = await createNotifications(planned);
  return { ...result, skipped: result.skipped + (userIds.length - planned.length) };
}

export async function notifyUser(userId: string, input: NotifyInput): Promise<NotifyResult> {
  return notifyUsers([userId], input);
}

/** Notifies every member of the business whose role grants the permission. */
export async function notifyBusinessMembers(
  businessId: string,
  permission: BusinessPermission,
  input: Omit<NotifyInput, "businessId">,
): Promise<NotifyResult> {
  const members = await prisma.businessMember.findMany({
    where: { businessId },
    select: { userId: true, role: true },
  });
  const userIds = members.filter((member) => roleHasPermission(member.role, permission)).map((member) => member.userId);
  if (userIds.length === 0) {
    logger.debug({ businessId, type: input.type }, "No business members to notify");
    return { created: 0, skipped: 0, emailDeliveryIds: [] };
  }
  return notifyUsers(userIds, { ...input, businessId });
}

// ---------------------------------------------------------------------------------------------
// Reading notifications. Every query is scoped to the caller, and business notifications are only
// shown while the caller is still a member of that business.

async function visibleWhere(userId: string): Promise<Prisma.NotificationWhereInput> {
  const memberships = await prisma.businessMember.findMany({ where: { userId }, select: { businessId: true } });
  return {
    userId,
    channel: "IN_APP",
    OR: [{ businessId: null }, { businessId: { in: memberships.map((row) => row.businessId) } }],
  };
}

async function assertMember(userId: string, businessId: string): Promise<void> {
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId } },
    select: { id: true },
  });
  if (!member) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
}

function filterWhere(input: { type?: NotificationType; category?: MarkAllReadInput["category"]; businessId?: string }) {
  const where: Prisma.NotificationWhereInput[] = [];
  if (input.type) where.push({ type: input.type });
  if (input.category) where.push({ type: { in: typesInCategory(input.category) } });
  if (input.businessId) where.push({ businessId: input.businessId });
  return where;
}

export async function countUnread(userId: string): Promise<number> {
  return prisma.notification.count({ where: { AND: [await visibleWhere(userId), { readAt: null }] } });
}

export async function listNotifications(userId: string, query: NotificationListQuery): Promise<NotificationPage> {
  if (query.businessId) await assertMember(userId, query.businessId);
  const base = await visibleWhere(userId);
  const where: Prisma.NotificationWhereInput = {
    AND: [
      base,
      ...filterWhere(query),
      ...(query.read === undefined ? [] : [{ readAt: query.read ? { not: null } : null }]),
    ],
  };
  const [total, rows, unreadCount] = await prisma.$transaction([
    prisma.notification.count({ where }),
    prisma.notification.findMany({
      where,
      include: { business: { select: { businessName: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.notification.count({ where: { AND: [base, { readAt: null }] } }),
  ]);
  return { notifications: rows.map(toNotificationItem), page: query.page, limit: query.limit, total, unreadCount };
}

export async function markNotificationRead(
  userId: string,
  notificationId: string,
): Promise<{ notification: NotificationItem; unreadCount: number }> {
  const base = await visibleWhere(userId);
  // Ownership is part of the lookup. Another user's id behaves like an unknown id.
  const existing = await prisma.notification.findFirst({ where: { AND: [base, { id: notificationId }] }, select: { id: true } });
  if (!existing) throw new AppError(404, "NOT_FOUND", "Notification not found");
  await prisma.notification.updateMany({
    where: { id: existing.id, userId, readAt: null },
    data: { readAt: new Date() },
  });
  const row = await prisma.notification.findUniqueOrThrow({
    where: { id: existing.id },
    include: { business: { select: { businessName: true } } },
  });
  return { notification: toNotificationItem(row), unreadCount: await countUnread(userId) };
}

export async function markAllNotificationsRead(
  userId: string,
  input: MarkAllReadInput,
): Promise<{ updated: number; unreadCount: number }> {
  if (input.businessId) await assertMember(userId, input.businessId);
  const base = await visibleWhere(userId);
  const result = await prisma.notification.updateMany({
    where: { AND: [base, ...filterWhere(input), { readAt: null }] },
    data: { readAt: new Date() },
  });
  return { updated: result.count, unreadCount: await countUnread(userId) };
}

export async function getPreferences(userId: string): Promise<NotificationPreferences> {
  const row = await prisma.notificationPreference.findUnique({ where: { userId } });
  return toPreferences(row);
}

export async function updatePreferences(
  userId: string,
  input: UpdateNotificationPreferencesInput,
): Promise<NotificationPreferences> {
  const row = await prisma.notificationPreference.upsert({
    where: { userId },
    create: { userId, ...input },
    update: input,
  });
  return toPreferences(row);
}
