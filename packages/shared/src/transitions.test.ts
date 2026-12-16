import { describe, expect, it } from "vitest";
import {
  assertTransition,
  canTransition,
  InvalidTransitionError,
  invoiceTransitions,
  paymentTransitions,
  settlementTransitions,
} from "./transitions";

describe("invoice transitions", () => {
  it("allows issue, payment, and cancellation from the documented states", () => {
    expect(canTransition(invoiceTransitions, "DRAFT", "ISSUED")).toBe(true);
    expect(canTransition(invoiceTransitions, "ISSUED", "PAID")).toBe(true);
    expect(canTransition(invoiceTransitions, "ISSUED", "PARTIALLY_PAID")).toBe(true);
    expect(canTransition(invoiceTransitions, "PARTIALLY_PAID", "PAID")).toBe(true);
    expect(canTransition(invoiceTransitions, "DRAFT", "CANCELLED")).toBe(true);
  });

  it("blocks cancellation after money has been received and blocks terminal changes", () => {
    expect(canTransition(invoiceTransitions, "PARTIALLY_PAID", "CANCELLED")).toBe(false);
    expect(canTransition(invoiceTransitions, "PAID", "CANCELLED")).toBe(false);
    expect(canTransition(invoiceTransitions, "CANCELLED", "ISSUED")).toBe(false);
    expect(() => assertTransition("invoice", invoiceTransitions, "PAID", "DRAFT")).toThrow(
      InvalidTransitionError,
    );
  });
});

describe("payment transitions", () => {
  it("requires confirmation to pass through confirming before confirmed", () => {
    expect(canTransition(paymentTransitions, "PENDING", "CONFIRMING")).toBe(true);
    expect(canTransition(paymentTransitions, "CONFIRMING", "CONFIRMED")).toBe(true);
    expect(canTransition(paymentTransitions, "PENDING", "CONFIRMED")).toBe(false);
    expect(canTransition(paymentTransitions, "CREATED", "CONFIRMED")).toBe(false);
  });

  it("treats confirmed, failed, and expired as terminal", () => {
    expect(canTransition(paymentTransitions, "CONFIRMED", "FAILED")).toBe(false);
    expect(canTransition(paymentTransitions, "FAILED", "PENDING")).toBe(false);
    expect(canTransition(paymentTransitions, "EXPIRED", "PENDING")).toBe(false);
  });
});

describe("settlement transitions", () => {
  it("reaches completed only from processing", () => {
    expect(canTransition(settlementTransitions, "PROCESSING", "COMPLETED")).toBe(true);
    expect(canTransition(settlementTransitions, "QUOTED", "COMPLETED")).toBe(false);
    expect(canTransition(settlementTransitions, "NOT_REQUESTED", "COMPLETED")).toBe(false);
  });

  it("allows a failed payout to be quoted again and blocks completed changes", () => {
    expect(canTransition(settlementTransitions, "FAILED", "QUOTE_PENDING")).toBe(true);
    expect(canTransition(settlementTransitions, "COMPLETED", "FAILED")).toBe(false);
  });
});
