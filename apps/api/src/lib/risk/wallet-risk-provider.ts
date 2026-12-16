import { randomUUID } from "node:crypto";
import { env } from "../../config/env";

/**
 * Blockchain analytics boundary. No analytics service is integrated.
 *
 * Adapter architecture: an approved provider is added by implementing WalletRiskProvider in its own
 * module, reading credentials from environment variables, documenting it in
 * docs/SCREENING_INTEGRATION.md, and registering it with setWalletRiskProvider at startup.
 * No provider's API is assumed here.
 *
 * An unavailable provider is never a clean result: it reports "unavailable", which assessments
 * record as an incomplete check.
 */

export type WalletRiskOutcome =
  | { status: "no_indicators"; provider: string; reference: string; assessedAt: Date; simulated: boolean }
  | {
      status: "risk_indicators";
      provider: string;
      reference: string;
      assessedAt: Date;
      simulated: boolean;
      /** As the provider described them. */
      indicators: Array<{ category: string; description: string }>;
    }
  | { status: "inconclusive"; provider: string; reference: string; assessedAt: Date; simulated: boolean; reason: string }
  | { status: "unavailable"; reason: string };

export type TransactionRiskSubject = {
  digest: string | null;
  network: string;
  senderAddress: string;
  recipientAddress: string | null;
  tokenType: string;
  amountBase: bigint;
};

export interface WalletRiskProvider {
  readonly name: string;
  readonly simulated: boolean;
  assessWallet(subject: { address: string; network: string }): Promise<WalletRiskOutcome>;
  assessTransaction(subject: TransactionRiskSubject): Promise<WalletRiskOutcome>;
  getProviderStatus(): Promise<{ available: boolean; detail: string }>;
}

export class NotConfiguredWalletRiskProvider implements WalletRiskProvider {
  readonly name = "not-configured";
  readonly simulated = false;

  async assessWallet(): Promise<WalletRiskOutcome> {
    return { status: "unavailable", reason: "No wallet risk provider is configured" };
  }

  async assessTransaction(): Promise<WalletRiskOutcome> {
    return { status: "unavailable", reason: "No wallet risk provider is configured" };
  }

  async getProviderStatus() {
    return { available: false, detail: "No blockchain analytics provider is configured. Wallet risk is reported as unavailable, not as clean." };
  }
}

/**
 * SIMULATED wallet risk for development and tests. It has no risk intelligence. Results depend only
 * on test markers at the end of the address:
 * - ...bad0 -> risk indicators (simulated)
 * - ...cafe -> inconclusive (simulated)
 * - ...fa11 -> provider failure
 * - anything else -> no indicators (simulated)
 */
export class MockWalletRiskProvider implements WalletRiskProvider {
  readonly name = "mock-wallet-risk";
  readonly simulated = true;

  async assessWallet(subject: { address: string; network: string }): Promise<WalletRiskOutcome> {
    const address = subject.address.toLowerCase();
    const reference = `MOCK-WALLET-RISK-${randomUUID()}`;
    const assessedAt = new Date();
    if (address.endsWith("fa11")) throw new Error("Simulated wallet risk provider failure");
    if (address.endsWith("bad0")) {
      return {
        status: "risk_indicators",
        provider: this.name,
        reference,
        assessedAt,
        simulated: true,
        indicators: [{ category: "SIMULATED", description: "SIMULATED indicator triggered by a test marker. Not real risk intelligence." }],
      };
    }
    if (address.endsWith("cafe")) {
      return { status: "inconclusive", provider: this.name, reference, assessedAt, simulated: true, reason: "SIMULATED inconclusive result" };
    }
    return { status: "no_indicators", provider: this.name, reference, assessedAt, simulated: true };
  }

  async assessTransaction(subject: TransactionRiskSubject): Promise<WalletRiskOutcome> {
    return this.assessWallet({ address: subject.senderAddress, network: subject.network });
  }

  async getProviderStatus() {
    return { available: true, detail: "SIMULATED wallet risk for development and tests. No blockchain analytics service is used." };
  }
}

let provider: WalletRiskProvider = env.walletRiskProvider === "mock" ? new MockWalletRiskProvider() : new NotConfiguredWalletRiskProvider();

export function walletRiskProvider(): WalletRiskProvider {
  return provider;
}

export function setWalletRiskProvider(next: WalletRiskProvider): void {
  provider = next;
}
