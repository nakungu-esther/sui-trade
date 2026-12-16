import { env } from "../config/env";
import { AppError } from "./errors";
import { prisma } from "./prisma";
import { suitradeContract } from "./sui/contract";

/**
 * Payment processing (payment intents, on-chain verification wiring, settlement) is not built yet.
 * Until it is, payments are unavailable whatever the configuration says.
 */
export const PAYMENT_FLOW_IMPLEMENTED = false;

export type PaymentAvailability = {
  enabled: boolean;
  network: string;
  /** Human-readable reason when disabled. Safe to show to users. */
  reason: string | null;
  killSwitchEngaged: boolean;
};

export async function killSwitchEngaged(): Promise<boolean> {
  const flag = await prisma.platformFlag.findUnique({ where: { key: "payments_kill_switch" }, select: { engaged: true } });
  return flag?.engaged ?? false;
}

/**
 * Decided on the server from configuration and the kill switch only. Nothing a client sends can
 * turn payments on.
 */
export async function paymentAvailability(): Promise<PaymentAvailability> {
  const network = env.suiNetwork;
  const engaged = await killSwitchEngaged();
  const off = (reason: string): PaymentAvailability => ({ enabled: false, network, reason, killSwitchEngaged: engaged });
  if (engaged) return off("Payments are paused by the platform operator.");
  if (!env.paymentsEnabled) return off("Payments are switched off for this environment.");
  if (network === "mainnet" && !env.mainnetPaymentsEnabled) return off("Mainnet payments have not been approved.");
  if (!suitradeContract()) return off("The payment contract is not configured for this network.");
  if (!PAYMENT_FLOW_IMPLEMENTED) return off("Payment processing is not available yet.");
  return { enabled: true, network, reason: null, killSwitchEngaged: false };
}

/** Call at the top of every payment-creating code path. */
export async function assertPaymentsAvailable(): Promise<void> {
  const availability = await paymentAvailability();
  if (!availability.enabled) {
    throw new AppError(503, "PAYMENTS_UNAVAILABLE", availability.reason ?? "Payments are unavailable");
  }
}

export async function setKillSwitch(engaged: boolean, actorUserId: string, reason: string, ipAddress: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.platformFlag.upsert({
      where: { key: "payments_kill_switch" },
      create: { key: "payments_kill_switch", engaged, reason, updatedByUserId: actorUserId },
      update: { engaged, reason, updatedByUserId: actorUserId, updatedAt: new Date() },
    });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: engaged ? "platform.payments_kill_switch_engaged" : "platform.payments_kill_switch_released",
        entityType: "platform_flag",
        entityId: "payments_kill_switch",
        metadata: { reason },
        ipAddress,
      },
    });
  });
}
