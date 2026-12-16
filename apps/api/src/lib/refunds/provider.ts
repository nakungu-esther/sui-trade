import { createHmac, randomUUID } from "node:crypto";
import { isValidTransactionDigest, normalizeSuiAddress } from "@mysten/sui/utils";
import { env } from "../../config/env";
import { transactionSource } from "../sui/chain";
import { normalizeCoinType } from "../sui/contract";
import type { ChainTransaction } from "../sui/payment-verification";

/**
 * Refund execution. A refund on Sui is a new outgoing transaction from the merchant's own wallet to
 * the payer. It never reverses the original transaction, and SuiTrade never holds keys: the merchant
 * signs in their own wallet (or a custody provider they control). The API then reads the
 * transaction from a full node and checks it itself. A digest sent by a browser proves nothing
 * until that check passes.
 */

/** What the merchant's wallet must sign. Every value comes from the API's own records. */
export type RefundInstruction = {
  refundId: string;
  refundReference: string;
  network: string;
  /** The business wallet that received the original payment and must send the refund. */
  sender: string;
  recipient: string;
  coinType: string;
  amountBase: bigint;
};

export type RefundRejection =
  | "TRANSACTION_NOT_FOUND"
  | "NOT_FINAL"
  | "DETAILS_UNAVAILABLE"
  | "TRANSACTION_FAILED"
  | "SENDER_MISMATCH"
  | "RECIPIENT_NOT_CREDITED"
  | "AMOUNT_MISMATCH";

/** Reasons that may change on a later check. Anything else is final. */
export const retryableRefundRejections: ReadonlySet<RefundRejection> = new Set<RefundRejection>([
  "TRANSACTION_NOT_FOUND",
  "NOT_FINAL",
  "DETAILS_UNAVAILABLE",
]);

export type RefundVerification =
  | { ok: true; digest: string; checkpoint: string | null; simulated: boolean }
  | { ok: false; reason: RefundRejection };

export type RefundStart = {
  providerReference: string;
  /** Mock only: the digest the simulated wallet "produced". Real providers return null. */
  simulatedDigest: string | null;
};

export type RefundProviderStatus = "awaiting_signature" | "pending_finality" | "confirmed" | "failed" | "unknown";

export interface RefundProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** Prepares a refund for signing. It does not sign or send anything. */
  createRefund(instruction: RefundInstruction): Promise<RefundStart>;
  getRefundStatus(instruction: RefundInstruction, digest: string | null): Promise<RefundProviderStatus>;
  /** Independent check of the transaction the merchant reported. */
  verifyRefundTransaction(digest: string, instruction: RefundInstruction): Promise<RefundVerification>;
  isDigest(value: string): boolean;
}

/**
 * Decides whether a transaction pays the refund. Pure: the caller fetches the transaction by digest
 * from a trusted full node. The recipient must be credited exactly the refund amount in the refund's
 * coin type, by a successful, checkpointed transaction signed by the expected business wallet.
 */
export function checkRefundTransaction(tx: ChainTransaction, expected: RefundInstruction): RefundVerification {
  if (!tx.status.success) return { ok: false, reason: "TRANSACTION_FAILED" };
  if (tx.checkpoint === null) return { ok: false, reason: "NOT_FINAL" };
  if (!tx.sender || !tx.balanceChanges) return { ok: false, reason: "DETAILS_UNAVAILABLE" };
  if (normalizeSuiAddress(tx.sender) !== normalizeSuiAddress(expected.sender)) return { ok: false, reason: "SENDER_MISMATCH" };
  const recipient = normalizeSuiAddress(expected.recipient);
  const coinType = normalizeCoinType(expected.coinType);
  let credited = BigInt(0);
  for (const change of tx.balanceChanges) {
    if (normalizeSuiAddress(change.address) !== recipient) continue;
    if (normalizeCoinType(change.coinType) !== coinType) continue;
    if (!/^-?\d+$/.test(change.amount)) return { ok: false, reason: "DETAILS_UNAVAILABLE" };
    credited += BigInt(change.amount);
  }
  if (credited <= BigInt(0)) return { ok: false, reason: "RECIPIENT_NOT_CREDITED" };
  if (credited !== expected.amountBase) return { ok: false, reason: "AMOUNT_MISMATCH" };
  return { ok: true, digest: tx.digest, checkpoint: tx.checkpoint, simulated: false };
}

/** The merchant signs in their own Sui wallet; the API verifies on chain. */
export class SuiWalletRefundProvider implements RefundProvider {
  readonly name = "sui-wallet";
  readonly simulated = false;

  async createRefund(instruction: RefundInstruction): Promise<RefundStart> {
    return { providerReference: `WALLET-${instruction.refundReference}`, simulatedDigest: null };
  }

  async getRefundStatus(instruction: RefundInstruction, digest: string | null): Promise<RefundProviderStatus> {
    if (!digest) return "awaiting_signature";
    const result = await this.verifyRefundTransaction(digest, instruction);
    if (result.ok) return "confirmed";
    if (result.reason === "TRANSACTION_NOT_FOUND") return "unknown";
    return retryableRefundRejections.has(result.reason) ? "pending_finality" : "failed";
  }

  async verifyRefundTransaction(digest: string, instruction: RefundInstruction): Promise<RefundVerification> {
    if (!this.isDigest(digest)) return { ok: false, reason: "TRANSACTION_NOT_FOUND" };
    const tx = await transactionSource().getTransaction(digest);
    if (!tx) return { ok: false, reason: "TRANSACTION_NOT_FOUND" };
    if (tx.digest !== digest) return { ok: false, reason: "TRANSACTION_NOT_FOUND" };
    return checkRefundTransaction(tx, instruction);
  }

  isDigest(value: string): boolean {
    return isValidTransactionDigest(value);
  }
}

/**
 * SIMULATED. Development and tests only (env.ts refuses it elsewhere). No transaction exists: the
 * mock derives one digest per refund and accepts only that digest for that refund. A destination
 * address ending in "fa11" simulates a transaction that failed on chain.
 */
export class MockRefundProvider implements RefundProvider {
  readonly name = "mock";
  readonly simulated = true;

  private digestFor(instruction: RefundInstruction): string {
    const tag = createHmac("sha256", env.jwtSecret).update(`mock-refund:${instruction.refundId}`).digest("hex").slice(0, 40);
    return `MOCK-TX-${tag}`;
  }

  async createRefund(instruction: RefundInstruction): Promise<RefundStart> {
    return { providerReference: `MOCK-REFUND-${randomUUID()}`, simulatedDigest: this.digestFor(instruction) };
  }

  async getRefundStatus(instruction: RefundInstruction, digest: string | null): Promise<RefundProviderStatus> {
    if (!digest) return "awaiting_signature";
    const result = await this.verifyRefundTransaction(digest, instruction);
    return result.ok ? "confirmed" : result.reason === "TRANSACTION_NOT_FOUND" ? "unknown" : "failed";
  }

  async verifyRefundTransaction(digest: string, instruction: RefundInstruction): Promise<RefundVerification> {
    if (digest !== this.digestFor(instruction)) return { ok: false, reason: "TRANSACTION_NOT_FOUND" };
    if (instruction.recipient.toLowerCase().endsWith("fa11")) return { ok: false, reason: "TRANSACTION_FAILED" };
    return { ok: true, digest, checkpoint: null, simulated: true };
  }

  isDigest(value: string): boolean {
    return /^MOCK-TX-[0-9a-f]{40}$/.test(value);
  }
}

let override: RefundProvider | null | undefined;

export function refundProvider(): RefundProvider | null {
  if (override !== undefined) return override;
  if (env.refunds.provider === "mock") return new MockRefundProvider();
  if (env.refunds.provider === "sui-wallet") return new SuiWalletRefundProvider();
  return null;
}

/** Tests only. Pass undefined to return to configuration. */
export function setRefundProvider(next: RefundProvider | null | undefined): void {
  override = next;
}
