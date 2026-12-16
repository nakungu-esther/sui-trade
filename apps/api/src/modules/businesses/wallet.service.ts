import { randomBytes } from "node:crypto";
import type { CreateWalletInput, VerifyWalletInput } from "@suitrade/validation";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { normalizeWalletAddress, signatureControlsAddress, walletChallengeMessage } from "../../lib/sui-wallet";
import { sha256 } from "../../lib/tokens";
import { notificationEvents } from "../notifications/events";
import { toWalletProfile } from "./business.presenter";

const CHALLENGE_TTL_MS = 15 * 60 * 1000;

export async function listWallets(businessId: string) {
  const wallets = await prisma.wallet.findMany({
    where: { businessId },
    orderBy: { createdAt: "asc" },
  });
  return wallets.map(toWalletProfile);
}

export async function createWallet(businessId: string, actorUserId: string, input: CreateWalletInput, meta: RequestMeta) {
  const walletAddress = normalizeWalletAddress(input.walletAddress);
  try {
    const wallet = await prisma.$transaction(async (tx) => {
      const created = await tx.wallet.create({
        data: {
          businessId,
          walletAddress,
          network: input.network,
          label: input.label,
          isVerified: false,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "wallet.create",
          entityType: "wallet",
          entityId: created.id,
          metadata: { businessId, network: input.network },
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    notificationEvents.walletConnected(wallet.id, actorUserId);
    return toWalletProfile(wallet);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "WALLET_IN_USE", "This wallet address is already registered on that network");
    }
    throw error;
  }
}

export async function deleteWallet(businessId: string, walletId: string, actorUserId: string, meta: RequestMeta) {
  const wallet = await prisma.wallet.findFirst({ where: { id: walletId, businessId }, select: { id: true } });
  if (!wallet) throw new AppError(404, "NOT_FOUND", "Wallet not found");
  await prisma.$transaction(async (tx) => {
    await tx.wallet.delete({ where: { id: wallet.id } });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "wallet.delete",
        entityType: "wallet",
        entityId: wallet.id,
        metadata: { businessId },
        ipAddress: meta.ipAddress,
      },
    });
  });
}

export async function createWalletChallenge(businessId: string, walletId: string, actorUserId: string, meta: RequestMeta) {
  const wallet = await prisma.wallet.findFirst({ where: { id: walletId, businessId } });
  if (!wallet) throw new AppError(404, "NOT_FOUND", "Wallet not found");
  const nonce = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
  const message = walletChallengeMessage({
    businessId,
    walletAddress: wallet.walletAddress,
    network: wallet.network,
    nonce,
  });
  await prisma.$transaction(async (tx) => {
    await tx.walletVerificationChallenge.updateMany({
      where: { walletId: wallet.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    await tx.walletVerificationChallenge.create({
      data: { walletId: wallet.id, nonceHash: sha256(nonce), expiresAt },
    });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "wallet.challenge_created",
        entityType: "wallet",
        entityId: wallet.id,
        metadata: { businessId },
        ipAddress: meta.ipAddress,
      },
    });
  });
  return { message, nonce, expiresAt: expiresAt.toISOString() };
}

export async function verifyWalletOwnership(
  businessId: string,
  walletId: string,
  actorUserId: string,
  input: VerifyWalletInput,
  meta: RequestMeta,
) {
  const wallet = await prisma.wallet.findFirst({ where: { id: walletId, businessId } });
  if (!wallet) throw new AppError(404, "NOT_FOUND", "Wallet not found");
  const challenge = await prisma.walletVerificationChallenge.findFirst({
    where: {
      walletId: wallet.id,
      nonceHash: sha256(input.nonce),
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
  });
  if (!challenge) throw new AppError(400, "CHALLENGE_INVALID", "The wallet challenge is invalid or expired");
  const message = walletChallengeMessage({
    businessId,
    walletAddress: wallet.walletAddress,
    network: wallet.network,
    nonce: input.nonce,
  });
  const valid = await signatureControlsAddress(message, input.signature, wallet.walletAddress);
  if (!valid) {
    throw new AppError(400, "WALLET_VERIFICATION_FAILED", "The signature does not prove control of this address");
  }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.walletVerificationChallenge.update({
      where: { id: challenge.id },
      data: { consumedAt: new Date() },
    });
    const saved = await tx.wallet.update({ where: { id: wallet.id }, data: { isVerified: true } });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: "wallet.verified",
        entityType: "wallet",
        entityId: wallet.id,
        metadata: { businessId, network: wallet.network },
        ipAddress: meta.ipAddress,
      },
    });
    return saved;
  });
  notificationEvents.walletVerified(updated.id, actorUserId);
  return toWalletProfile(updated);
}
