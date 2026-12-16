export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const AMOUNT_PATTERN = /^(\d+)(?:\.(\d+))?$/;

/**
 * Parse a decimal amount string into integer minor units.
 * "10.50" with 2 decimals becomes 1050n. Scientific notation and
 * JavaScript numbers are rejected so financial values never pass through floats.
 */
export function parseMinorUnits(input: string, decimals: number): bigint {
  assertDecimals(decimals);
  const trimmed = input.trim();
  const match = AMOUNT_PATTERN.exec(trimmed);
  if (!match) {
    throw new MoneyError("Enter a positive decimal amount without commas or exponents");
  }

  const whole = match[1];
  const fraction = match[2] ?? "";
  if (whole === undefined) {
    throw new MoneyError("Enter a positive decimal amount");
  }
  if (fraction.length > decimals) {
    throw new MoneyError(`Use at most ${decimals} decimal places`);
  }
  if (whole.length > 24) {
    throw new MoneyError("Amount is too large");
  }

  const digits = `${whole}${fraction.padEnd(decimals, "0")}`.replace(/^0+/, "");
  return BigInt(digits.length === 0 ? "0" : digits);
}

/** Format minor units with a fixed number of decimal places, using only integer arithmetic. */
export function formatMinorUnits(minor: bigint, decimals: number): string {
  assertDecimals(decimals);
  const negative = minor < BigInt(0);
  const absolute = negative ? -minor : minor;
  const raw = absolute.toString().padStart(decimals + 1, "0");
  const body =
    decimals === 0 ? raw : `${raw.slice(0, -decimals)}.${raw.slice(-decimals)}`;
  return negative ? `-${body}` : body;
}

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new MoneyError("Decimal places must be an integer from 0 to 18");
  }
}
