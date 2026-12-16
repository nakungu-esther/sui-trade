import type { BusinessVerificationStatus } from "./statuses";

/**
 * Business verification state machine.
 *
 * NOT_STARTED -> IN_PROGRESS -> SUBMITTED -> UNDER_REVIEW -> APPROVED
 *                                                         -> REJECTED
 *                                                         -> REQUIRES_MORE_INFORMATION -> SUBMITTED
 *
 * APPROVED has no exits: changing an approved business needs a new, explicit process, never an
 * edit of the existing decision. REJECTED can start again as a new draft.
 */
export const verificationTransitions: Record<BusinessVerificationStatus, readonly BusinessVerificationStatus[]> = {
  NOT_STARTED: ["IN_PROGRESS", "SUBMITTED"],
  IN_PROGRESS: ["SUBMITTED"],
  SUBMITTED: ["UNDER_REVIEW", "APPROVED", "REJECTED", "REQUIRES_MORE_INFORMATION"],
  UNDER_REVIEW: ["APPROVED", "REJECTED", "REQUIRES_MORE_INFORMATION"],
  REQUIRES_MORE_INFORMATION: ["SUBMITTED"],
  REJECTED: ["IN_PROGRESS", "SUBMITTED"],
  APPROVED: [],
};

export function canTransitionVerification(from: BusinessVerificationStatus, to: BusinessVerificationStatus): boolean {
  return verificationTransitions[from].includes(to);
}

/** Statuses in which the merchant may still edit the onboarding profile, documents and owners. */
export const merchantEditableStatuses: readonly BusinessVerificationStatus[] = [
  "NOT_STARTED",
  "IN_PROGRESS",
  "REQUIRES_MORE_INFORMATION",
  "REJECTED",
];

/** Statuses a reviewer can decide from. */
export const reviewableStatuses: readonly BusinessVerificationStatus[] = ["SUBMITTED", "UNDER_REVIEW"];

export const businessVerificationLabels: Record<BusinessVerificationStatus, string> = {
  NOT_STARTED: "Not started",
  IN_PROGRESS: "In progress",
  SUBMITTED: "Submitted",
  UNDER_REVIEW: "Under review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  REQUIRES_MORE_INFORMATION: "More information needed",
};

export const documentCategories = [
  "REGISTRATION_CERTIFICATE",
  "TRADING_LICENCE",
  "PROOF_OF_ADDRESS",
  "OWNER_IDENTITY",
  "OTHER",
] as const;
export type DocumentCategory = (typeof documentCategories)[number];

export const documentCategoryLabels: Record<DocumentCategory, string> = {
  REGISTRATION_CERTIFICATE: "Certificate of registration",
  TRADING_LICENCE: "Trading licence",
  PROOF_OF_ADDRESS: "Proof of business address",
  OWNER_IDENTITY: "Identity document of an owner or director",
  OTHER: "Other supporting document",
};

export const documentScanStatuses = ["NOT_SCANNED", "CLEAN", "INFECTED", "FAILED"] as const;
export type DocumentScanStatus = (typeof documentScanStatuses)[number];

export const expectedMonthlyVolumes = [
  "UNDER_10K",
  "FROM_10K_TO_50K",
  "FROM_50K_TO_250K",
  "FROM_250K_TO_1M",
  "OVER_1M",
] as const;
export type ExpectedMonthlyVolume = (typeof expectedMonthlyVolumes)[number];

export const expectedMonthlyVolumeLabels: Record<ExpectedMonthlyVolume, string> = {
  UNDER_10K: "Under 10,000 USD",
  FROM_10K_TO_50K: "10,000 to 50,000 USD",
  FROM_50K_TO_250K: "50,000 to 250,000 USD",
  FROM_250K_TO_1M: "250,000 to 1,000,000 USD",
  OVER_1M: "Over 1,000,000 USD",
};

export const ownerRoles = ["DIRECTOR", "SHAREHOLDER", "SIGNATORY", "OTHER"] as const;
export type OwnerRole = (typeof ownerRoles)[number];

/** Ownership is stored in basis points (1 = 0.01 %) so no floating-point arithmetic is needed. */
export const FULL_OWNERSHIP_BASIS_POINTS = 10_000;

export type OnboardingCountry = {
  code: string;
  name: string;
  currency: string;
  /**
   * Documents SuiTrade Africa asks for before a manual review. This is a platform review policy,
   * not a statement of what the law of the country requires.
   */
  requiredDocuments: readonly DocumentCategory[];
};

/** Countries that can onboard today. Uganda first; add entries here to extend. */
export const onboardingCountries: readonly OnboardingCountry[] = [
  {
    code: "UG",
    name: "Uganda",
    currency: "UGX",
    requiredDocuments: ["REGISTRATION_CERTIFICATE", "OWNER_IDENTITY"],
  },
];

export function onboardingCountry(code: string): OnboardingCountry | undefined {
  return onboardingCountries.find((country) => country.code === code.trim().toUpperCase());
}

/** Platform default for countries without their own entry. */
export const defaultRequiredDocuments: readonly DocumentCategory[] = ["REGISTRATION_CERTIFICATE", "OWNER_IDENTITY"];

export function requiredDocumentsFor(countryCode: string): readonly DocumentCategory[] {
  return onboardingCountry(countryCode)?.requiredDocuments ?? defaultRequiredDocuments;
}

export const merchantReadinessStates = ["READY", "INCOMPLETE", "UNDER_REVIEW", "BLOCKED"] as const;
export type MerchantReadinessState = (typeof merchantReadinessStates)[number];
