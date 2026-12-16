import { formatRate, parseRate } from "@suitrade/shared";
import { env } from "../../config/env";
import { prisma } from "../prisma";

/**
 * Exchange-rate provider abstraction.
 *
 * - "manual": rates recorded by platform administrators, each with a source reference and an expiry.
 * - "mock": fixed illustrative rates for development and automated tests. env.ts refuses it outside
 *   APP_ENV=development. Its rates are stored with simulated=true and labelled as mock everywhere.
 *   They are not market rates.
 * - "none" (default): conversion is unavailable.
 *
 * No external market-data provider is integrated. An adapter for one implements this interface and
 * must be documented in docs/EXCHANGE_RATE_MANAGEMENT.md before it is enabled.
 */

export type ProviderRate = {
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal string, quote-currency units per one base-currency unit. */
  rate: string;
  effectiveAt: Date;
  expiresAt: Date;
  sourceReference: string | null;
  /** Set when the provider's rate is already a stored row (manual rates). */
  recordId?: string;
};

export type ProviderStatus = { available: boolean; detail: string };

export interface ExchangeRateProvider {
  readonly name: string;
  readonly simulated: boolean;
  getRate(baseCurrency: string, quoteCurrency: string): Promise<ProviderRate | null>;
  getRates(baseCurrency: string, quoteCurrencies: string[]): Promise<ProviderRate[]>;
  getProviderStatus(): Promise<ProviderStatus>;
}

/**
 * Illustrative values only, chosen to be round and obviously not live. Units of each currency per
 * one US dollar. Cross rates go through USD with integer arithmetic.
 */
const MOCK_PER_USD: Record<string, string> = {
  USD: "1",
  UGX: "3700",
  EUR: "0.9",
  GBP: "0.8",
  KES: "130",
  TZS: "2600",
  RWF: "1400",
  ZAR: "18",
  NGN: "1500",
  SUI: "0.5",
};
const MOCK_TTL_MS = 15 * 60_000;
const SCALE = BigInt(10) ** BigInt(18);

export class MockExchangeRateProvider implements ExchangeRateProvider {
  readonly name = "mock";
  readonly simulated = true;

  async getRate(baseCurrency: string, quoteCurrency: string): Promise<ProviderRate | null> {
    const base = MOCK_PER_USD[baseCurrency];
    const quote = MOCK_PER_USD[quoteCurrency];
    if (!base || !quote || baseCurrency === quoteCurrency) return null;
    // quote per base = (quote per USD) / (base per USD), rounded down to 18 decimals.
    const scaled = (parseRate(quote) * SCALE) / parseRate(base);
    if (scaled <= BigInt(0)) return null;
    const now = Date.now();
    return {
      baseCurrency,
      quoteCurrency,
      rate: formatRate(scaled),
      effectiveAt: new Date(now),
      expiresAt: new Date(now + MOCK_TTL_MS),
      sourceReference: "MOCK RATE - development and tests only, not a market rate",
    };
  }

  async getRates(baseCurrency: string, quoteCurrencies: string[]): Promise<ProviderRate[]> {
    const rates = await Promise.all(quoteCurrencies.map((quote) => this.getRate(baseCurrency, quote)));
    return rates.filter((rate): rate is ProviderRate => rate !== null);
  }

  async getProviderStatus(): Promise<ProviderStatus> {
    return { available: true, detail: "Mock rates for development and tests. Not market rates." };
  }
}

/** Serves the latest rate an administrator recorded for the exact pair, if it is still active and unexpired. */
export class ManualExchangeRateProvider implements ExchangeRateProvider {
  readonly name = "manual";
  readonly simulated = false;

  async getRate(baseCurrency: string, quoteCurrency: string): Promise<ProviderRate | null> {
    const now = new Date();
    // The latest recorded rate in effect decides. If it was revoked or has expired there is no rate:
    // an older recording is never used in its place.
    const row = await prisma.exchangeRate.findFirst({
      where: { provider: "manual", baseCurrency, quoteCurrency, effectiveAt: { lte: now } },
      orderBy: [{ effectiveAt: "desc" }, { createdAt: "desc" }],
    });
    if (!row || row.status !== "ACTIVE" || row.expiresAt <= now) return null;
    return {
      baseCurrency,
      quoteCurrency,
      rate: row.rate.toFixed(18),
      effectiveAt: row.effectiveAt,
      expiresAt: row.expiresAt,
      sourceReference: row.sourceReference,
      recordId: row.id,
    };
  }

  async getRates(baseCurrency: string, quoteCurrencies: string[]): Promise<ProviderRate[]> {
    const rates = await Promise.all(quoteCurrencies.map((quote) => this.getRate(baseCurrency, quote)));
    return rates.filter((rate): rate is ProviderRate => rate !== null);
  }

  async getProviderStatus(): Promise<ProviderStatus> {
    const now = new Date();
    const count = await prisma.exchangeRate.count({
      where: { provider: "manual", status: "ACTIVE", effectiveAt: { lte: now }, expiresAt: { gt: now } },
    });
    return count > 0
      ? { available: true, detail: `${count} administrator-recorded rate(s) in force.` }
      : { available: false, detail: "No administrator-recorded rate is currently in force." };
  }
}

let override: ExchangeRateProvider | null | undefined;

export function exchangeRateProvider(): ExchangeRateProvider | null {
  if (override !== undefined) return override;
  if (env.exchangeRateProvider === "mock") return new MockExchangeRateProvider();
  if (env.exchangeRateProvider === "manual") return new ManualExchangeRateProvider();
  return null;
}

/** Tests only. Pass undefined to return to configuration. */
export function setExchangeRateProvider(next: ExchangeRateProvider | null | undefined): void {
  override = next;
}
