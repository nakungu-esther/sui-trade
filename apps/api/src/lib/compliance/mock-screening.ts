import { randomUUID } from "node:crypto";
import type {
  BusinessScreeningSubject,
  ComplianceCheckOutcome,
  PersonScreeningSubject,
  ProviderStatus,
  ScreeningProvider,
  WalletScreeningSubject,
} from "./providers";

/**
 * SIMULATED screening for development and automated tests. It checks no list.
 *
 * Results depend only on explicit test markers, so it can never produce a "match" against a real
 * person or business:
 * - a name containing MOCK-MATCH        -> potential match (simulated)
 * - a name containing MOCK-INCONCLUSIVE -> inconclusive (simulated)
 * - a name containing MOCK-UNAVAILABLE  -> provider failure (recorded as unavailable)
 * - a wallet address ending in bad0     -> potential match (simulated)
 * - a wallet address ending in fa11     -> provider failure
 * - anything else                        -> clear (simulated)
 */
export class MockScreeningProvider implements ScreeningProvider {
  readonly name = "mock-screening";
  readonly simulated = true;

  private outcome(marker: "MATCH" | "INCONCLUSIVE" | "UNAVAILABLE" | null): ComplianceCheckOutcome {
    const reference = `MOCK-SCREEN-${randomUUID()}`;
    const checkedAt = new Date();
    if (marker === "UNAVAILABLE") throw new Error("Simulated screening provider failure");
    if (marker === "MATCH") {
      return {
        status: "review_required",
        provider: this.name,
        reference,
        checkedAt,
        simulated: true,
        reasons: ["SIMULATED potential match triggered by a test marker. This is not a sanctions-list result."],
        matches: [{ listName: "SIMULATED TEST LIST (not a real list)", matchedName: null, score: null }],
      };
    }
    if (marker === "INCONCLUSIVE") {
      return { status: "inconclusive", provider: this.name, reference, checkedAt, simulated: true, reason: "SIMULATED inconclusive result triggered by a test marker." };
    }
    return { status: "clear", provider: this.name, reference, checkedAt, simulated: true };
  }

  private nameMarker(name: string): "MATCH" | "INCONCLUSIVE" | "UNAVAILABLE" | null {
    const upper = name.toUpperCase();
    if (upper.includes("MOCK-UNAVAILABLE")) return "UNAVAILABLE";
    if (upper.includes("MOCK-INCONCLUSIVE")) return "INCONCLUSIVE";
    if (upper.includes("MOCK-MATCH")) return "MATCH";
    return null;
  }

  async screenBusiness(subject: BusinessScreeningSubject): Promise<ComplianceCheckOutcome> {
    return this.outcome(this.nameMarker(subject.name));
  }

  async screenBeneficialOwner(subject: PersonScreeningSubject): Promise<ComplianceCheckOutcome> {
    return this.outcome(this.nameMarker(subject.fullName));
  }

  async screenWallet(subject: WalletScreeningSubject): Promise<ComplianceCheckOutcome> {
    const address = subject.address.toLowerCase();
    if (address.endsWith("fa11")) return this.outcome("UNAVAILABLE");
    if (address.endsWith("bad0")) return this.outcome("MATCH");
    return this.outcome(null);
  }

  async getScreeningStatus(): Promise<ProviderStatus> {
    return { available: true, detail: "SIMULATED screening for development and tests. No sanctions or watchlist is checked." };
  }
}
