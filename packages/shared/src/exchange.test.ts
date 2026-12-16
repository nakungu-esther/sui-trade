import { describe, expect, it } from "vitest";
import { convertMinor, formatRate, parseRate, percentageFee } from "./exchange";

describe("rates", () => {
  it("parses and formats without floating point", () => {
    expect(parseRate("3700.25")).toBe(3700250000000000000000n);
    expect(formatRate(parseRate("3700.25"))).toBe("3700.25");
    expect(formatRate(parseRate("0.000000000000000001"))).toBe("0.000000000000000001");
    // 0.1 + 0.2 style inputs stay exact.
    expect(parseRate("0.1") + parseRate("0.2")).toBe(parseRate("0.3"));
  });

  it("rejects zero, negative, exponent and over-precise rates", () => {
    for (const bad of ["0", "0.0", "-1", "1e3", "1.0000000000000000001", "", "abc", "1,000"]) {
      expect(() => parseRate(bad)).toThrow();
    }
  });
});

describe("conversion", () => {
  it("converts between currencies with different decimals and rounds once", () => {
    // 100.00 USD at 3700.25 UGX per USD = 370025 UGX (0 decimals)
    expect(convertMinor({ sourceMinor: 10_000n, sourceDecimals: 2, rateScaled: parseRate("3700.25"), targetDecimals: 0, rounding: "up" })).toBe(370_025n);
    // 1 UGX to USD at 0.00027 USD per UGX = 0.00027 USD -> rounds up to 0.01, down to 0.00
    const rate = parseRate("0.00027");
    expect(convertMinor({ sourceMinor: 1n, sourceDecimals: 0, rateScaled: rate, targetDecimals: 2, rounding: "up" })).toBe(1n);
    expect(convertMinor({ sourceMinor: 1n, sourceDecimals: 0, rateScaled: rate, targetDecimals: 2, rounding: "down" })).toBe(0n);
    // 10.00 USD to a 9-decimal token at 0.25 token per USD = 2.5 tokens
    expect(convertMinor({ sourceMinor: 1_000n, sourceDecimals: 2, rateScaled: parseRate("0.25"), targetDecimals: 9, rounding: "up" })).toBe(2_500_000_000n);
  });

  it("handles amounts beyond Number.MAX_SAFE_INTEGER exactly", () => {
    const big = 9_007_199_254_740_993n; // 2^53 + 1
    expect(convertMinor({ sourceMinor: big, sourceDecimals: 0, rateScaled: parseRate("1"), targetDecimals: 0, rounding: "down" })).toBe(big);
  });

  it("refuses zero amounts and rates", () => {
    expect(() => convertMinor({ sourceMinor: 0n, sourceDecimals: 2, rateScaled: parseRate("1"), targetDecimals: 2, rounding: "up" })).toThrow();
    expect(() => convertMinor({ sourceMinor: 1n, sourceDecimals: 2, rateScaled: 0n, targetDecimals: 2, rounding: "up" })).toThrow();
  });
});

describe("fees", () => {
  it("rounds percentage fees up and adds the fixed part", () => {
    expect(percentageFee(10_001n, 100)).toBe(101n); // 1 % of 100.01 = 1.0001 -> 1.01
    expect(percentageFee(10_000n, 0)).toBe(0n);
    expect(percentageFee(10_000n, 50, 25n)).toBe(75n);
    expect(() => percentageFee(10_000n, -1)).toThrow();
    expect(() => percentageFee(10_000n, 10_001)).toThrow();
  });
});
