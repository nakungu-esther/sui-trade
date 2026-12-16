import { notificationCategories, notificationTypes } from "@suitrade/shared";
import { z } from "zod";

const booleanString = z.enum(["true", "false"]).transform((value) => value === "true");

export const notificationListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  type: z.enum(notificationTypes).optional(),
  category: z.enum(notificationCategories).optional(),
  read: booleanString.optional(),
  businessId: z.uuid().optional(),
});

export const markAllReadSchema = z.strictObject({
  type: z.enum(notificationTypes).optional(),
  category: z.enum(notificationCategories).optional(),
  businessId: z.uuid().optional(),
});

/** True when the runtime knows this IANA zone, such as Africa/Kampala. */
export function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { error: "Choose a valid time zone" });

export const updateNotificationPreferencesSchema = z
  .strictObject({
    emailEnabled: z.boolean(),
    inAppEnabled: z.boolean(),
    paymentAlerts: z.boolean(),
    invoiceAlerts: z.boolean(),
    settlementAlerts: z.boolean(),
    reconciliationAlerts: z.boolean(),
    securityAlerts: z.boolean(),
    timezone: timeZoneSchema,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { error: "Change at least one preference" });

export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;
export type MarkAllReadInput = z.infer<typeof markAllReadSchema>;
export type UpdateNotificationPreferencesInput = z.infer<typeof updateNotificationPreferencesSchema>;
