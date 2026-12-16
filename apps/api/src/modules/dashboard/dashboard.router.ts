import { Router } from "express";
import { AppError } from "../../lib/errors";
import { asyncHandler } from "../../lib/http";
import { authenticate } from "../../middleware/authenticate";
import { getDashboardSummary } from "./dashboard.service";

export const dashboardRouter = Router();

dashboardRouter.use(authenticate);

dashboardRouter.get(
  "/summary",
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const summary = await getDashboardSummary(req.user);
    res.json({ success: true, data: summary });
  }),
);
