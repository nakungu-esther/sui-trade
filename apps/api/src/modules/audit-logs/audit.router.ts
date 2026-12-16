import { cursorPaginationQuery } from "@suitrade/validation";
import { Router } from "express";
import { AppError, validationDetails } from "../../lib/errors";
import { asyncHandler, firstQuery } from "../../lib/http";
import { authenticate } from "../../middleware/authenticate";
import { requirePlatformRole } from "../../middleware/authorize";
import { listAuditLogs } from "./audit.service";

export const auditRouter = Router();

auditRouter.use(authenticate, requirePlatformRole("PLATFORM_ADMIN"));

auditRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const limit = firstQuery(req.query.limit);
    const cursor = firstQuery(req.query.cursor);
    const parsed = cursorPaginationQuery.safeParse({
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!parsed.success) {
      throw new AppError(422, "VALIDATION_ERROR", "Request validation failed", validationDetails(parsed.error));
    }
    const page = await listAuditLogs(parsed.data);
    res.json({ success: true, data: page });
  }),
);
