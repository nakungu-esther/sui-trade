import { randomUUID } from "node:crypto";
import { percentageFee } from "@suitrade/shared";
import { env } from "../../config/env";

/**
 * Fiat payout provider abstraction. No real payout provider is integrated, and no real money is
 * paid out. The mock exists for development and tests only (env.ts refuses it elsewhere); its
 * settlements are stored with simulated=true.
 *
 * A payout is complete only when the provider confirms it. A confirmed blockchain payment is a
 * separate fact and never completes a payout.
 */
export interface PayoutProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** The provider's own fee for paying out this amount, in the payout currency's minor units. */
  estimateFee(currency: string, amountMinor: bigint): Promise<bigint>;
  /** Starts a payout. Returns the provider's reference; completion arrives later. */
  submitPayout(input: { settlementId: string; currency: string; amountMinor: bigint }): Promise<{ providerReference: string }>;
}

export class MockPayoutProvider implements PayoutProvider {
  readonly name = "mock";
  readonly simulated = true;

  /** Illustrative 1 % fee. Not any real provider's pricing. */
  async estimateFee(_currency: string, amountMinor: bigint): Promise<bigint> {
    return percentageFee(amountMinor, 100);
  }

  async submitPayout(): Promise<{ providerReference: string }> {
    return { providerReference: `MOCK-PAYOUT-${randomUUID()}` };
  }
}

let override: PayoutProvider | null | undefined;

export function payoutProvider(): PayoutProvider | null {
  if (override !== undefined) return override;
  return env.payoutProvider === "mock" ? new MockPayoutProvider() : null;
}

/** Tests only. Pass undefined to return to configuration. */
export function setPayoutProvider(next: PayoutProvider | null | undefined): void {
  override = next;
}
