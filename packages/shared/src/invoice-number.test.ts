import { describe, expect, it } from "vitest";
import { InvoiceNumberError, nextInvoiceNumber } from "./invoice-number";

describe("nextInvoiceNumber", () => {
  it("starts a yearly sequence and increments within the same business year", () => {
    expect(nextInvoiceNumber(null, 2026)).toBe("INV-2026-000001");
    expect(nextInvoiceNumber("INV-2026-000001", 2026)).toBe("INV-2026-000002");
    expect(nextInvoiceNumber("INV-2026-000099", 2026)).toBe("INV-2026-000100");
  });

  it("restarts when the year changes", () => {
    expect(nextInvoiceNumber("INV-2025-000044", 2026)).toBe("INV-2026-000001");
  });

  it("rejects a malformed previous number and an exhausted sequence", () => {
    expect(() => nextInvoiceNumber("INV-2026-12", 2026)).toThrow(InvoiceNumberError);
    expect(() => nextInvoiceNumber("INV-2026-999999", 2026)).toThrow(InvoiceNumberError);
    expect(() => nextInvoiceNumber(null, 1999)).toThrow(InvoiceNumberError);
  });
});
