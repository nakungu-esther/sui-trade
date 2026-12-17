import { Router } from "express";
import { AppError } from "../../lib/errors";
import { asyncHandler, firstQuery } from "../../lib/http";
import { authenticate } from "../../middleware/authenticate";
import { getDashboardSummary } from "./dashboard.service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dashboardRouter = Router();

dashboardRouter.use(authenticate);

dashboardRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const raw = req.query.businessId;
    let businessId: string | undefined;
    if (raw !== undefined) {
      // One plain UUID only. Repeated parameters are refused rather than guessed at.
      const value = Array.isArray(raw) ? undefined : firstQuery(raw);
      if (typeof value !== "string" || !UUID.test(value)) {
        throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
      }
      businessId = value;
    }
    const summary = await getDashboardSummary(req.user, businessId);
    res.json({ success: true, data: summary });
  }),
);
