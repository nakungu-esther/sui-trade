import { MoneyError, formatMinorUnits } from "./money";

/**
 * Exchange-rate arithmetic with integers only.
 *
 * A rate is "units of the quote currency per one unit of the base currency" and is held as an
 * integer scaled by 10^18. Amounts are integers in each currency's minor units. Nothing here uses
 * JavaScript numbers for money, so no value passes through a float.
 */
export const RATE_DECIMALS = 18;
const RATE_SCALE = BigInt(10) ** BigInt(RATE_DECIMALS);
const RATE_PATTERN = /^(\d{1,20})(?:\.(\d{1,18}))?$/;

export const currencyTypes = ["FIAT", "DIGITAL"] as const;
export type CurrencyType = (typeof currencyTypes)[number];

export type CurrencyInfo = {
  code: string;
  name: string;
  symbol: string;
  decimals: number;
  type: CurrencyType;
  enabled: boolean;
};

export const CURRENCY_CODE_PATTERN = /^[A-Z][A-Z0-9]{2,9}$/;

/** "3700.25" -> 3700250000000000000000n. Rejects zero, negatives, exponents and more than 18 decimals. */
export function parseRate(input: string): bigint {
  const match = RATE_PATTERN.exec(input.trim());
  if (!match) throw new MoneyError("A rate must be a positive decimal number with at most 18 decimal places");
  const scaled = BigInt(match[1] ?? "0") * RATE_SCALE + BigInt((match[2] ?? "").padEnd(RATE_DECIMALS, "0") || "0");
  if (scaled <= BigInt(0)) throw new MoneyError("A rate must be greater than zero");
  return scaled;
}

/** Scaled rate back to a decimal string without trailing zeros: 3700250000000000000000n -> "3700.25". */
export function formatRate(scaled: bigint): string {
  if (scaled <= BigInt(0)) throw new MoneyError("A rate must be greater than zero");
  const text = formatMinorUnits(scaled, RATE_DECIMALS);
  return text.replace(/\.?0+$/, "");
}

function pow10(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 36) throw new MoneyError("Unsupported precision");
  return BigInt(10) ** BigInt(exponent);
}

function divide(numerator: bigint, denominator: bigint, rounding: "up" | "down"): bigint {
  const quotient = numerator / denominator;
  if (rounding === "up" && quotient * denominator !== numerator) return quotient + BigInt(1);
  return quotient;
}

/**
 * Converts an amount in source minor units to target minor units.
 * target = source × rate × 10^targetDecimals / 10^sourceDecimals, rounded once at the end.
 */
export function convertMinor(input: {
  sourceMinor: bigint;
  sourceDecimals: number;
  rateScaled: bigint;
  targetDecimals: number;
  rounding: "up" | "down";
}): bigint {
  if (input.sourceMinor <= BigInt(0)) throw new MoneyError("The amount must be greater than zero");
  if (input.rateScaled <= BigInt(0)) throw new MoneyError("A rate must be greater than zero");
  const numerator = input.sourceMinor * input.rateScaled * pow10(input.targetDecimals);
  const denominator = pow10(input.sourceDecimals) * RATE_SCALE;
  return divide(numerator, denominator, input.rounding);
}

/** Fee in basis points of an amount, rounded up so a fee is never under-charged, plus a fixed part. */
export function percentageFee(amountMinor: bigint, basisPoints: number, fixedMinor: bigint = BigInt(0)): bigint {
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) throw new MoneyError("Fee must be 0 to 10000 basis points");
  if (amountMinor < BigInt(0) || fixedMinor < BigInt(0)) throw new MoneyError("Amounts cannot be negative");
  return divide(amountMinor * BigInt(basisPoints), BigInt(10_000), "up") + fixedMinor;
}

/** Formats an amount with its currency code, using integer arithmetic only: "USh 3,700" style is left to the UI. */
export function formatMoney(minor: bigint, currency: Pick<CurrencyInfo, "code" | "decimals">): string {
  return `${formatMinorUnits(minor, currency.decimals)} ${currency.code}`;
}
