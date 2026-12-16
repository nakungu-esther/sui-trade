import { bcs } from "@mysten/sui/bcs";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { eventType, normalizeCoinType, type SuitradeEventName } from "./contract";

/** A Sui event as every transport returns it. Decoding uses the BCS bytes, never the JSON view. */
export type ChainEvent = {
  packageId: string;
  module: string;
  sender: string;
  eventType: string;
  bcs: Uint8Array;
};

// BCS layouts mirror contracts/suitrade/sources/events.move field by field. ID and ascii::String
// are single-field structs, so they encode like an address and a byte string.
const InvoicePaidBcs = bcs.struct("InvoicePaid", {
  registry_id: bcs.Address,
  business_ref: bcs.byteVector(),
  invoice_ref: bcs.byteVector(),
  payment_ref: bcs.byteVector(),
  payer: bcs.Address,
  recipient: bcs.Address,
  amount: bcs.u64(),
  coin_type: bcs.string(),
  timestamp_ms: bcs.u64(),
});

const RecipientConfirmedBcs = bcs.struct("RecipientConfirmed", {
  registry_id: bcs.Address,
  business_ref: bcs.byteVector(),
  recipient: bcs.Address,
});

export type InvoicePaidEvent = {
  registryId: string;
  businessRef: string;
  invoiceRef: string;
  paymentRef: string;
  payer: string;
  recipient: string;
  amount: bigint;
  coinType: string;
  timestampMs: bigint;
};

export type RecipientConfirmedEvent = {
  registryId: string;
  businessRef: string;
  recipient: string;
};

const decoder = new TextDecoder("utf-8", { fatal: true });

/** True when the event type is exactly `<packageId>::events::<name>`, compared in normalized form. */
export function isSuitradeEvent(event: ChainEvent, packageId: string, name: SuitradeEventName): boolean {
  const separator = event.eventType.indexOf("::");
  if (separator < 0) return false;
  const address = event.eventType.slice(0, separator);
  const rest = event.eventType.slice(separator);
  try {
    return `${normalizeSuiAddress(address)}${rest}` === eventType(packageId, name);
  } catch {
    return false;
  }
}

/** Returns null when the bytes do not decode as the expected layout. */
export function decodeInvoicePaid(event: ChainEvent): InvoicePaidEvent | null {
  try {
    const raw = InvoicePaidBcs.parse(event.bcs);
    return {
      registryId: normalizeSuiAddress(raw.registry_id),
      businessRef: decoder.decode(new Uint8Array(raw.business_ref)),
      invoiceRef: decoder.decode(new Uint8Array(raw.invoice_ref)),
      paymentRef: decoder.decode(new Uint8Array(raw.payment_ref)),
      payer: normalizeSuiAddress(raw.payer),
      recipient: normalizeSuiAddress(raw.recipient),
      amount: BigInt(raw.amount),
      coinType: normalizeCoinType(raw.coin_type),
      timestampMs: BigInt(raw.timestamp_ms),
    };
  } catch {
    return null;
  }
}

export function decodeRecipientConfirmed(event: ChainEvent): RecipientConfirmedEvent | null {
  try {
    const raw = RecipientConfirmedBcs.parse(event.bcs);
    return {
      registryId: normalizeSuiAddress(raw.registry_id),
      businessRef: decoder.decode(new Uint8Array(raw.business_ref)),
      recipient: normalizeSuiAddress(raw.recipient),
    };
  } catch {
    return null;
  }
}

/** Test helper and fixture builder: encodes an InvoicePaid payload exactly as Move would. */
export function encodeInvoicePaid(value: InvoicePaidEvent): Uint8Array {
  const encoder = new TextEncoder();
  return InvoicePaidBcs.serialize({
    registry_id: value.registryId,
    business_ref: encoder.encode(value.businessRef),
    invoice_ref: encoder.encode(value.invoiceRef),
    payment_ref: encoder.encode(value.paymentRef),
    payer: value.payer,
    recipient: value.recipient,
    amount: value.amount,
    coin_type: value.coinType.replace(/^0x/, ""),
    timestamp_ms: value.timestampMs,
  }).toBytes();
}
