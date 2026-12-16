import { describe, expect, it } from "vitest";
import { MoneyError } from "./money";
import { quoteInvoice } from "./invoice-totals";

describe("invoice totals", () => {
  it("calculates line totals, tax, and discount with integer minor units", () => {
    const quote = quoteInvoice({
      currency: "USD",
      decimals: 2,
      items: [
        { description: "Coffee", quantity: "2.5", unitPrice: "10.00" },
        { description: "Bags", quantity: "1", unitPrice: "4.50" },
      ],
      tax: "1.25",
      discount: "0.50",
    });
    expect(quote.subtotalMinor).toBe(BigInt(2950));
    expect(quote.taxMinor).toBe(BigInt(125));
    expect(quote.discountMinor).toBe(BigInt(50));
    expect(quote.totalMinor).toBe(BigInt(3025));
  });

  it("rejects a discount larger than the amount due and a zero quantity", () => {
    expect(() =>
      quoteInvoice({
        currency: "UGX",
        decimals: 0,
        items: [{ description: "Coffee", quantity: "1", unitPrice: "1000" }],
        tax: "0",
        discount: "1001",
      }),
    ).toThrow(MoneyError);
    expect(() =>
      quoteInvoice({
        currency: "UGX",
        decimals: 0,
        items: [{ description: "Coffee", quantity: "0", unitPrice: "1000" }],
        tax: "0",
        discount: "0",
      }),
    ).toThrow(MoneyError);
  });
});
