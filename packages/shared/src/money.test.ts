import { describe, expect, it } from "vitest";
import { formatMinorUnits, MoneyError, parseMinorUnits } from "./money";

describe("parseMinorUnits", () => {
  it("converts decimal strings to integer minor units", () => {
    expect(parseMinorUnits("10.50", 2)).toBe(1050n);
    expect(parseMinorUnits("10.5", 2)).toBe(1050n);
    expect(parseMinorUnits("10", 2)).toBe(1000n);
    expect(parseMinorUnits("0.01", 2)).toBe(1n);
    expect(parseMinorUnits("0001.50", 2)).toBe(150n);
    expect(parseMinorUnits("1", 0)).toBe(1n);
    expect(parseMinorUnits("10.50", 6)).toBe(10500000n);
  });

  it("rejects values that would require floating-point arithmetic", () => {
    const rejected = ["1.001", "1e2", "1,000", "10.", "", " ", "-1", "+1", "NaN", "Infinity", "1.2.3"];
    for (const value of rejected) {
      expect(() => parseMinorUnits(value, 2)).toThrow(MoneyError);
    }
  });

  it("rejects an excessive number of decimal places", () => {
    expect(() => parseMinorUnits("1.5", 0)).toThrow(MoneyError);
    expect(() => parseMinorUnits("1", -1)).toThrow(MoneyError);
    expect(() => parseMinorUnits("1", 19)).toThrow(MoneyError);
  });
});

describe("formatMinorUnits", () => {
  it("renders fixed-scale decimal strings from bigint minor units", () => {
    expect(formatMinorUnits(1050n, 2)).toBe("10.50");
    expect(formatMinorUnits(1000n, 2)).toBe("10.00");
    expect(formatMinorUnits(1n, 2)).toBe("0.01");
    expect(formatMinorUnits(0n, 0)).toBe("0");
    expect(formatMinorUnits(-250n, 2)).toBe("-2.50");
    expect(formatMinorUnits(10500000n, 6)).toBe("10.500000");
  });

  it("round-trips through parse and format", () => {
    expect(formatMinorUnits(parseMinorUnits("250000", 0), 0)).toBe("250000");
    expect(parseMinorUnits(formatMinorUnits(123456n, 6), 6)).toBe(123456n);
  });
});
