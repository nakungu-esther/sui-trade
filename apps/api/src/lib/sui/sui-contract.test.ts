import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { describe, expect, it } from "vitest";
import { normalizeCoinType, referenceBytes, type SuitradeContract } from "./contract";
import { GrpcTransactionSource } from "./chain";
import { decodeInvoicePaid, encodeInvoicePaid, isSuitradeEvent, type ChainEvent, type InvoicePaidEvent } from "./events";
import { checkInvoicePayment, type ChainTransaction, type ExpectedPayment } from "./payment-verification";
import { buildConfirmRecipientTransaction, buildPayInvoiceTransaction } from "./transactions";

const PACKAGE = `0x${"ab".repeat(32)}`;
const OTHER_PACKAGE = `0x${"cd".repeat(32)}`;
const REGISTRY = `0x${"12".repeat(32)}`;
const RECIPIENT = new Ed25519Keypair().toSuiAddress();
const PAYER = new Ed25519Keypair().toSuiAddress();
const USD = `0x${"9f".repeat(32)}::usd::USD`;
const contract: SuitradeContract = { network: "testnet", packageId: PACKAGE, registryId: REGISTRY };

const businessRef = "5b1d7c1e-8a7e-4bb4-9c0e-2b7f0f7a1a01";
const invoiceRef = "0d6f7f3e-1b2c-4e1a-9f51-6a0c2f1d9e02";
const paymentRef = "8e9a3c4d-5f60-4a71-8b92-0c1d2e3f4a03";

const expected: ExpectedPayment = {
  contract,
  businessRef,
  invoiceRef,
  paymentRef,
  recipient: RECIPIENT,
  coinType: USD,
  amount: 1_500_000n,
};

function paid(overrides: Partial<InvoicePaidEvent> = {}): InvoicePaidEvent {
  return {
    registryId: REGISTRY,
    businessRef,
    invoiceRef,
    paymentRef,
    payer: PAYER,
    recipient: RECIPIENT,
    amount: 1_500_000n,
    coinType: normalizeCoinType(USD),
    timestampMs: 1_765_000_000_000n,
    ...overrides,
  };
}

function event(value: InvoicePaidEvent, packageId = PACKAGE): ChainEvent {
  return {
    packageId,
    module: "payment",
    sender: PAYER,
    eventType: `${packageId}::events::InvoicePaid`,
    bcs: encodeInvoicePaid(value),
  };
}

function tx(events: ChainEvent[], overrides: Partial<ChainTransaction> = {}): ChainTransaction {
  return { digest: "8vB9oUQdj1EYc1uGiLDvdJWVJ6m3CZYrWzRTuL4fR3Mc", status: { success: true }, checkpoint: "1200", events, ...overrides };
}

function uleb(length: number): number[] {
  const out: number[] = [];
  let value = length;
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value) byte |= 0x80;
    out.push(byte);
  } while (value);
  return out;
}

function hexBytes(address: string): number[] {
  return Array.from(Buffer.from(address.slice(2), "hex"));
}

function u64le(value: bigint): number[] {
  return Array.from({ length: 8 }, (_, index) => Number((value >> BigInt(index * 8)) & 0xffn));
}

describe("InvoicePaid decoding", () => {
  it("decodes bytes laid out by the Move struct definition, field by field", () => {
    const text = (value: string) => {
      const bytes = Array.from(new TextEncoder().encode(value));
      return [...uleb(bytes.length), ...bytes];
    };
    const coinType = `${"9f".repeat(32)}::usd::USD`;
    const manual = new Uint8Array([
      ...hexBytes(REGISTRY),
      ...text(businessRef),
      ...text(invoiceRef),
      ...text(paymentRef),
      ...hexBytes(PAYER),
      ...hexBytes(RECIPIENT),
      ...u64le(1_500_000n),
      ...text(coinType),
      ...u64le(1_765_000_000_000n),
    ]);
    const decoded = decodeInvoicePaid({ ...event(paid()), bcs: manual });
    expect(decoded).toEqual(paid());
    expect(Array.from(encodeInvoicePaid(paid()))).toEqual(Array.from(manual));
  });

  it("rejects truncated bytes and invalid UTF-8 references", () => {
    expect(decodeInvoicePaid({ ...event(paid()), bcs: new Uint8Array([1, 2, 3]) })).toBeNull();
    const bad = new Uint8Array([...hexBytes(REGISTRY), 1, 0xff]);
    expect(decodeInvoicePaid({ ...event(paid()), bcs: bad })).toBeNull();
  });

  it("matches event types only from the configured package, with or without leading zeros", () => {
    expect(isSuitradeEvent(event(paid()), PACKAGE, "InvoicePaid")).toBe(true);
    expect(isSuitradeEvent(event(paid(), OTHER_PACKAGE), PACKAGE, "InvoicePaid")).toBe(false);
    const short = `0x2::events::InvoicePaid`;
    expect(isSuitradeEvent({ ...event(paid()), eventType: short }, "0x0000000000000000000000000000000000000000000000000000000000000002", "InvoicePaid")).toBe(true);
    expect(isSuitradeEvent({ ...event(paid()), eventType: `${PACKAGE}::events::RecipientConfirmed` }, PACKAGE, "InvoicePaid")).toBe(false);
    expect(isSuitradeEvent({ ...event(paid()), eventType: "garbage" }, PACKAGE, "InvoicePaid")).toBe(false);
  });

  it("normalizes coin types written with and without the 0x prefix", () => {
    expect(normalizeCoinType("0x2::sui::SUI")).toBe(normalizeCoinType(`${"0".repeat(63)}2::sui::SUI`));
  });
});

describe("checkInvoicePayment", () => {
  it("accepts a final, successful transaction whose event matches every expected field", () => {
    const result = checkInvoicePayment(tx([event(paid())]), expected);
    expect(result).toMatchObject({ ok: true, checkpoint: "1200" });
    if (result.ok) expect(result.event.amount).toBe(1_500_000n);
  });

  it.each([
    ["a failed transaction", tx([event(paid())], { status: { success: false } }), "TRANSACTION_FAILED"],
    ["a transaction not yet in a checkpoint", tx([event(paid())], { checkpoint: null }), "NOT_FINAL"],
    ["no events", tx([]), "EVENT_MISSING"],
    ["a look-alike event from another package", tx([event(paid(), OTHER_PACKAGE)]), "EVENT_MISSING"],
    ["an event for another payment reference", tx([event(paid({ paymentRef: "other-payment" }))]), "REFERENCE_MISMATCH"],
    ["another invoice", tx([event(paid({ invoiceRef: "other-invoice" }))]), "REFERENCE_MISMATCH"],
    ["another business", tx([event(paid({ businessRef: "other-business" }))]), "REFERENCE_MISMATCH"],
    ["another registry", tx([event(paid({ registryId: `0x${"34".repeat(32)}` }))]), "REGISTRY_MISMATCH"],
    ["a different recipient", tx([event(paid({ recipient: PAYER }))]), "RECIPIENT_MISMATCH"],
    ["a different coin", tx([event(paid({ coinType: normalizeCoinType("0x2::sui::SUI") }))]), "COIN_TYPE_MISMATCH"],
    ["an underpayment", tx([event(paid({ amount: 1_499_999n }))]), "AMOUNT_MISMATCH"],
    ["an overpayment", tx([event(paid({ amount: 1_500_001n }))]), "AMOUNT_MISMATCH"],
    ["two events for the same reference", tx([event(paid()), event(paid())]), "DUPLICATE_EVENTS"],
    ["undecodable bytes", tx([{ ...event(paid()), bcs: new Uint8Array([0]) }]), "MALFORMED_EVENT"],
  ])("rejects %s", (_label, transaction, reason) => {
    expect(checkInvoicePayment(transaction, expected)).toEqual({ ok: false, reason });
  });

  it("finds the matching payment among several in one transaction", () => {
    const result = checkInvoicePayment(
      tx([event(paid({ paymentRef: "first", amount: 5n })), event(paid()), event(paid(), OTHER_PACKAGE)]),
      expected,
    );
    expect(result.ok).toBe(true);
  });
});

describe("transaction builders", () => {
  it("builds an unsigned pay_invoice call with the registry, references, amount and clock", () => {
    const transaction = buildPayInvoiceTransaction({
      contract,
      payer: PAYER,
      businessRef,
      invoiceRef,
      paymentRef,
      coinType: USD,
      amount: 1_500_000n,
    });
    const data = transaction.getData();
    expect(data.sender).toBe(PAYER);
    const call = data.commands.find((command) => command.$kind === "MoveCall")?.MoveCall;
    expect(call?.package).toBe(PACKAGE);
    expect(call?.module).toBe("payment");
    expect(call?.function).toBe("pay_invoice");
    expect(call?.typeArguments).toEqual([normalizeCoinType(USD)]);
    expect(call?.arguments).toHaveLength(7);
    expect(transaction.getData().inputs.some((input) => JSON.stringify(input).includes(REGISTRY.slice(2)))).toBe(true);
    expect(JSON.stringify(data.inputs)).toContain(`0x${"0".repeat(63)}6`);
  });

  it("refuses zero amounts and oversized references", () => {
    const base = { contract, payer: PAYER, businessRef, invoiceRef, paymentRef, coinType: USD };
    expect(() => buildPayInvoiceTransaction({ ...base, amount: 0n })).toThrow("positive");
    expect(() => buildPayInvoiceTransaction({ ...base, invoiceRef: "x".repeat(65), amount: 1n })).toThrow("1 to 64 bytes");
    expect(() => referenceBytes("")).toThrow();
  });

  it("builds confirm_recipient for the business wallet to sign", () => {
    const data = buildConfirmRecipientTransaction({ contract, wallet: RECIPIENT, businessRef }).getData();
    expect(data.sender).toBe(RECIPIENT);
    const call = data.commands[0]?.MoveCall;
    expect(`${call?.module}::${call?.function}`).toBe("registry::confirm_recipient");
  });
});

describe("GrpcTransactionSource", () => {
  it("returns null for a malformed digest without calling the network", async () => {
    const source = new GrpcTransactionSource("testnet", "http://127.0.0.1:1");
    await expect(source.getTransaction("not-a-digest")).resolves.toBeNull();
  });
});
