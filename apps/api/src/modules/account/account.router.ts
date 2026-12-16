import { deactivateAccountSchema } from "@suitrade/validation";
import { Router } from "express";
import { clearAuthCookies } from "../../lib/cookies";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { sensitiveActionLimiter } from "../../lib/rate-limit";
import { authenticate } from "../../middleware/authenticate";
import { csrfMiddleware } from "../../middleware/csrf";
import { deactivateAccount, exportAccountData } from "./account.service";

export const accountRouter = Router();
accountRouter.use(authenticate);

const exportLimiter = sensitiveActionLimiter({ limit: 5 });

accountRouter.get(
  "/export",
  exportLimiter,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const data = await exportAccountData(req.user.id, requestMeta(req));
    res.setHeader("Content-Disposition", 'attachment; filename="suitrade-account-export.json"');
    res.json({ success: true, data });
  }),
);

accountRouter.post(
  "/deactivate",
  exportLimiter,
  csrfMiddleware,
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(deactivateAccountSchema, req.body);
    await deactivateAccount(req.user.id, input, requestMeta(req));
    clearAuthCookies(res);
    res.json({ success: true, data: { deactivated: true } });
  }),
);
