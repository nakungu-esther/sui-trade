import { env } from "../../config/env";
import { MockScreeningProvider } from "./mock-screening";

/**
 * Interfaces for identity verification (KYC/KYB) and sanctions/watchlist screening providers.
 *
 * No real provider is integrated. The default implementation reports `not_performed`, so nothing in
 * the platform can mistake a missing check for a passed one. The mock provider exists for development
 * and tests only and labels every result as simulated. Verification approval is a manual review by a
 * platform administrator and does not mean either check was done.
 *
 * Which checks are legally required depends on the jurisdictions, licences and partners involved.
 * That is a decision for qualified counsel, not something this code asserts.
 */

export type ComplianceCheckOutcome =
  /** The provider ran the check and found nothing that needs review. */
  | { status: "clear"; provider: string; reference: string; checkedAt: Date; simulated?: boolean }
  /**
   * The provider reported a POTENTIAL match or problem. A person must review it; only a reviewer can
   * confirm a match.
   */
  | {
      status: "review_required";
      provider: string;
      reference: string;
      checkedAt: Date;
      reasons: string[];
      simulated?: boolean;
      /** As the provider described them. Never invented by SuiTrade. */
      matches?: Array<{ listName: string; matchedName: string | null; score: number | null }>;
    }
  /** The provider answered but could not decide. Never treat this as clear. */
  | { status: "inconclusive"; provider: string; reference: string; checkedAt: Date; reason: string; simulated?: boolean }
  /** The check did not run. Never treat this as clear. */
  | { status: "not_performed"; reason: string };

export type BusinessScreeningSubject = {
  businessId: string;
  name: string;
  country: string | null;
  registrationNumber: string | null;
};

export type PersonScreeningSubject = { ownerId: string; fullName: string; country: string | null };

export type WalletScreeningSubject = { address: string; network: string };

export type ProviderStatus = { available: boolean; detail: string };

/** Sanctions and watchlist screening. Step 20 boundary: results are stored and reviewed, never acted on automatically. */
export interface ScreeningProvider {
  readonly name: string;
  readonly simulated: boolean;
  screenBusiness(subject: BusinessScreeningSubject): Promise<ComplianceCheckOutcome>;
  screenBeneficialOwner(subject: PersonScreeningSubject): Promise<ComplianceCheckOutcome>;
  screenWallet(subject: WalletScreeningSubject): Promise<ComplianceCheckOutcome>;
  getScreeningStatus(): Promise<ProviderStatus>;
}

export interface IdentityVerificationProvider {
  readonly name: string;
  verifyBusiness(input: { businessId: string; name: string; country: string; registrationNumber: string | null }): Promise<ComplianceCheckOutcome>;
}

export class NotConfiguredScreeningProvider implements ScreeningProvider, IdentityVerificationProvider {
  readonly name = "not-configured";
  readonly simulated = false;

  async screenBusiness(): Promise<ComplianceCheckOutcome> {
    return { status: "not_performed", reason: "No sanctions screening provider is configured" };
  }

  async screenBeneficialOwner(): Promise<ComplianceCheckOutcome> {
    return { status: "not_performed", reason: "No sanctions screening provider is configured" };
  }

  async screenWallet(): Promise<ComplianceCheckOutcome> {
    return { status: "not_performed", reason: "No sanctions screening provider is configured" };
  }

  async getScreeningStatus(): Promise<ProviderStatus> {
    return { available: false, detail: "No sanctions screening provider is configured. Screening is reported as not performed." };
  }

  async verifyBusiness(): Promise<ComplianceCheckOutcome> {
    return { status: "not_performed", reason: "No identity verification provider is configured" };
  }
}

/** True only for an outcome a provider returned as clear. */
export function isClear(outcome: ComplianceCheckOutcome): boolean {
  return outcome.status === "clear";
}

let screening: ScreeningProvider = env.screeningProvider === "mock" ? new MockScreeningProvider() : new NotConfiguredScreeningProvider();
let identity: IdentityVerificationProvider = new NotConfiguredScreeningProvider();

export function screeningProvider(): ScreeningProvider {
  return screening;
}

export function identityProvider(): IdentityVerificationProvider {
  return identity;
}

/** For tests and for wiring a real, approved provider at startup. */
export function setComplianceProviders(next: { screening?: ScreeningProvider; identity?: IdentityVerificationProvider }): void {
  if (next.screening) screening = next.screening;
  if (next.identity) identity = next.identity;
}
