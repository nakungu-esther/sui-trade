import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { usableAssets } from "../../lib/assets";
import { AppError } from "../../lib/errors";
import { asyncHandler, parseBody, requestMeta } from "../../lib/http";
import { paymentAvailability, setKillSwitch } from "../../lib/payment-availability";
import { suitradeContract } from "../../lib/sui/contract";
import { authenticate } from "../../middleware/authenticate";
import { requirePlatformRole } from "../../middleware/authorize";
import { csrfMiddleware } from "../../middleware/csrf";

export const platformRouter = Router();

/** Public, read only. The web app shows this; it cannot change it. */
platformRouter.get(
  "/status",
  asyncHandler(async (_req, res) => {
    const contract = suitradeContract();
    const [payments, assets] = await Promise.all([paymentAvailability(), usableAssets(env.suiNetwork)]);
    res.json({
      success: true,
      data: {
        environment: env.appEnv,
        network: env.suiNetwork,
        contract: contract ? { packageId: contract.packageId, registryId: contract.registryId } : null,
        payments,
        assets: assets.map((asset) => ({ symbol: asset.symbol, coinType: asset.coinType, decimals: asset.decimals })),
      },
    });
  }),
);

const killSwitchSchema = z.strictObject({
  engaged: z.boolean(),
  reason: z.string().trim().min(5, { error: "Give a reason of at least 5 characters" }).max(300),
});

platformRouter.post(
  "/payments-kill-switch",
  authenticate,
  csrfMiddleware,
  requirePlatformRole("PLATFORM_ADMIN"),
  asyncHandler(async (req, res) => {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
    const input = parseBody(killSwitchSchema, req.body);
    await setKillSwitch(input.engaged, req.user.id, input.reason, requestMeta(req).ipAddress);
    res.json({ success: true, data: { payments: await paymentAvailability() } });
  }),
);
