import { normalizeSuiAddress } from "@mysten/sui/utils";
import { normalizeCoinType, type SuitradeContract } from "./contract";
import { decodeInvoicePaid, isSuitradeEvent, type ChainEvent, type InvoicePaidEvent } from "./events";

/** The subset of a Sui transaction the check needs. A gRPC or GraphQL transaction result fits it. */
export type ChainTransaction = {
  digest: string;
  status: { success: boolean };
  /** Null until the transaction is in a checkpoint, which is when it is final. */
  checkpoint: string | null;
  events: ChainEvent[];
  /** The signing address. Present when the source reads it; refund checks require it. */
  sender?: string;
  /** Net coin movements per address, base units as a signed integer string. Refund checks require them. */
  balanceChanges?: { coinType: string; address: string; amount: string }[];
};

/** What the API expects, taken from its own records, never from the client. */
export type ExpectedPayment = {
  contract: SuitradeContract;
  businessRef: string;
  invoiceRef: string;
  paymentRef: string;
  /** The business's verified wallet on this network. */
  recipient: string;
  /** From the server-side asset registry for this network. */
  coinType: string;
  /** Base units of the coin. */
  amount: bigint;
};

export type PaymentRejection =
  | "TRANSACTION_FAILED"
  | "NOT_FINAL"
  | "EVENT_MISSING"
  | "DUPLICATE_EVENTS"
  | "MALFORMED_EVENT"
  | "REGISTRY_MISMATCH"
  | "REFERENCE_MISMATCH"
  | "RECIPIENT_MISMATCH"
  | "COIN_TYPE_MISMATCH"
  | "AMOUNT_MISMATCH";

export type PaymentCheck =
  | { ok: true; digest: string; checkpoint: string; event: InvoicePaidEvent }
  | { ok: false; reason: PaymentRejection };

/**
 * Decides whether a transaction proves the expected invoice payment. It does no I/O, so the caller
 * must fetch the transaction from a trusted full node by digest, never accept one from the client.
 *
 * Only events whose type was defined by the configured package count. Another package can emit a
 * struct named InvoicePaid, but its type address differs.
 */
export function checkInvoicePayment(tx: ChainTransaction, expected: ExpectedPayment): PaymentCheck {
  if (!tx.status.success) return { ok: false, reason: "TRANSACTION_FAILED" };
  if (tx.checkpoint === null) return { ok: false, reason: "NOT_FINAL" };

  const ours = tx.events.filter((event) => isSuitradeEvent(event, expected.contract.packageId, "InvoicePaid"));
  if (ours.length === 0) return { ok: false, reason: "EVENT_MISSING" };
  const decoded = ours.map(decodeInvoicePaid);
  if (decoded.some((event) => event === null)) return { ok: false, reason: "MALFORMED_EVENT" };
  const matching = (decoded as InvoicePaidEvent[]).filter((event) => event.paymentRef === expected.paymentRef);
  if (matching.length === 0) return { ok: false, reason: "REFERENCE_MISMATCH" };
  if (matching.length > 1) return { ok: false, reason: "DUPLICATE_EVENTS" };
  const event = matching[0] as InvoicePaidEvent;

  if (event.registryId !== normalizeSuiAddress(expected.contract.registryId)) return { ok: false, reason: "REGISTRY_MISMATCH" };
  if (event.businessRef !== expected.businessRef || event.invoiceRef !== expected.invoiceRef) {
    return { ok: false, reason: "REFERENCE_MISMATCH" };
  }
  if (event.recipient !== normalizeSuiAddress(expected.recipient)) return { ok: false, reason: "RECIPIENT_MISMATCH" };
  if (event.coinType !== normalizeCoinType(expected.coinType)) return { ok: false, reason: "COIN_TYPE_MISMATCH" };
  if (event.amount !== expected.amount) return { ok: false, reason: "AMOUNT_MISMATCH" };
  return { ok: true, digest: tx.digest, checkpoint: tx.checkpoint, event };
}
