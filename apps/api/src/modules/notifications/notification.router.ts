import {
  markAllReadSchema,
  notificationListQuerySchema,
  updateNotificationPreferencesSchema,
} from "@suitrade/validation";
import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery, parseBody } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { csrfMiddleware } from "../../middleware/csrf";
import {
  countUnread,
  getPreferences,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updatePreferences,
} from "./notification.service";

const listKeys = ["page", "limit", "type", "category", "read", "businessId"] as const;

function userIdOf(req: Request): string {
  if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  return req.user.id;
}

/**
 * Read and acknowledge only. There is deliberately no route that creates a notification:
 * notifications come from internal events, never from a client request.
 */
export const notificationRouter = Router();

notificationRouter.use(authenticate);

notificationRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const raw: Record<string, unknown> = {};
    for (const key of listKeys) {
      const value = firstQuery(req.query[key]);
      if (value !== undefined && value !== "") raw[key] = value;
    }
    const query = parseBody(notificationListQuerySchema, raw);
    res.json({ success: true, data: await listNotifications(userIdOf(req), query) });
  }),
);

notificationRouter.get(
  "/unread-count",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { unreadCount: await countUnread(userIdOf(req)) } });
  }),
);

notificationRouter.patch(
  "/read-all",
  csrfMiddleware,
  sensitiveActionLimiter({ limit: 60, windowMs: 60 * 1000 }),
  asyncHandler(async (req, res) => {
    const input = parseBody(markAllReadSchema, req.body ?? {});
    res.json({ success: true, data: await markAllNotificationsRead(userIdOf(req), input) });
  }),
);

notificationRouter.patch(
  "/:notificationId/read",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const raw = req.params.notificationId;
    const parsed = z.uuid().safeParse(Array.isArray(raw) ? raw[0] : raw);
    if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Notification not found");
    res.json({ success: true, data: await markNotificationRead(userIdOf(req), parsed.data) });
  }),
);

export const notificationPreferenceRouter = Router();

notificationPreferenceRouter.use(authenticate);

notificationPreferenceRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: { preferences: await getPreferences(userIdOf(req)) } });
  }),
);

notificationPreferenceRouter.patch(
  "/",
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    const input = parseBody(updateNotificationPreferencesSchema, req.body);
    res.json({ success: true, data: { preferences: await updatePreferences(userIdOf(req), input) } });
  }),
);
