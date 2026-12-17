import type {
  BusinessRole,
  InvoiceStatus,
  NotificationCategory,
  NotificationType,
  PlatformRole,
  UserAccountStatus,
} from "@suitrade/shared";
import type { DailyCount } from "@suitrade/shared";

export type { BusinessPermission, BusinessRole, DailyCount, PlatformRole, UserAccountStatus } from "@suitrade/shared";

export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
};

export type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
};

export type PublicUser = {
  id: string;
  fullName: string;
  email: string;
  status: UserAccountStatus;
  platformRole: PlatformRole;
  /** True once the user proved control of the email address by following a verification link. */
  emailVerified: boolean;
  createdAt: string;
};

export type AuthSession = {
  user: PublicUser;
  csrfToken: string;
};

export type RecentTransaction = {
  id: string;
  reference: string;
  invoiceNumber: string | null;
  status: string;
  asset: string | null;
  amount: string | null;
  network: string | null;
  digest: string | null;
  createdAt: string;
};

export type DashboardSummary = {
  totalInvoices: number;
  confirmedPayments: number;
  pendingPayments: number;
  completedSettlements: number;
  failedTransactions: number;
  unreadNotifications: number;
  recentTransactions: RecentTransaction[];
  paymentActivity: DailyCount[];
  settlementActivity: DailyCount[];
  scope: "account" | "platform" | "business";
  /** The business the figures are limited to, after the API checked the caller's membership. */
  businessId: string | null;
  /** Which groups of figures the caller may see. A false group is returned as zero and should be hidden. */
  access: DashboardAccess;
};

export type DashboardAccess = {
  invoices: boolean;
  payments: boolean;
  settlements: boolean;
};

export type AuditLogEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string | null;
  businessId: string | null;
  requestId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: unknown;
  createdAt: string;
};

export type BusinessVerificationState =
  | "NOT_STARTED"
  | "IN_PROGRESS"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "REJECTED"
  | "REQUIRES_MORE_INFORMATION";

export type BusinessProfile = {
  id: string;
  businessName: string;
  registrationNumber: string | null;
  businessType: string;
  country: string;
  businessAddress: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  description: string | null;
  verificationStatus: BusinessVerificationState;
  ownerId: string;
  viewerRole: BusinessRole;
  createdAt: string;
  updatedAt: string;
};

export type BusinessMemberProfile = {
  id: string;
  userId: string;
  fullName: string;
  email: string;
  role: BusinessRole;
  createdAt: string;
};

export type BusinessInvitationProfile = {
  id: string;
  email: string;
  role: BusinessRole;
  expiresAt: string;
  acceptedAt: string | null;
  declinedAt: string | null;
  createdAt: string;
};

export type VerificationDocumentProfile = {
  id: string;
  fileName: string;
  contentType: string;
  category: string;
  scanStatus: string;
  sizeBytes: number | null;
  uploadedAt: string | null;
  /** True once attached to a submission. Submitted documents are kept and cannot be deleted. */
  submitted: boolean;
};

export type VerificationProfile = {
  status: BusinessVerificationState;
  verified: boolean;
  submission: {
    id: string;
    registrationNumber: string | null;
    businessAddress: string;
    contactEmail: string;
    contactPhone: string;
    website: string | null;
    description: string | null;
    documents: VerificationDocumentProfile[];
    rejectionReason: string | null;
    requestedInformation: string | null;
    reviewedAt: string | null;
    reviewerUserId: string | null;
    createdAt: string;
  } | null;
};

export type BusinessWalletProfile = {
  id: string;
  walletAddress: string;
  network: "testnet" | "mainnet";
  label: string | null;
  isVerified: boolean;
  createdAt: string;
};

export type AuditLogPage = {
  entries: AuditLogEntry[];
  nextCursor: string | null;
};

export type InvoiceLine = {
  id: string;
  description: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
};

export type InvoiceRecord = {
  id: string;
  businessId: string;
  businessName: string;
  invoiceNumber: string;
  buyerName: string;
  buyerEmail: string;
  buyerCompany: string | null;
  buyerCountry: string;
  buyerAddress: string | null;
  issueDate: string;
  dueDate: string;
  currency: string;
  subtotal: string;
  tax: string;
  discount: string;
  totalAmount: string;
  notes: string | null;
  terms: string | null;
  status: InvoiceStatus;
  items: InvoiceLine[];
  createdAt: string;
  updatedAt: string;
  /** Present only in the response that created or rotated the link. The API stores only its hash. */
  publicToken?: string;
  publicUrl?: string;
};

export type PublicInvoice = {
  businessName: string;
  businessCountry: string;
  invoiceNumber: string;
  buyerName: string;
  buyerCompany: string | null;
  issueDate: string;
  dueDate: string;
  currency: string;
  subtotal: string;
  tax: string;
  discount: string;
  totalAmount: string;
  notes: string | null;
  terms: string | null;
  status: InvoiceStatus;
  items: Array<Omit<InvoiceLine, "id">>;
  paymentEnabled: boolean;
};

export type InvoicePage = {
  invoices: InvoiceRecord[];
  page: number;
  limit: number;
  total: number;
};

export type NotificationItem = {
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  title: string;
  message: string;
  businessId: string | null;
  businessName: string | null;
  referenceType: string | null;
  referenceId: string | null;
  /** In-app path for the related invoice, payment, settlement, or wallet. Null when there is nothing to open. */
  link: string | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
};

export type NotificationPage = {
  notifications: NotificationItem[];
  page: number;
  limit: number;
  total: number;
  unreadCount: number;
};

export type NotificationPreferences = {
  emailEnabled: boolean;
  inAppEnabled: boolean;
  paymentAlerts: boolean;
  invoiceAlerts: boolean;
  settlementAlerts: boolean;
  reconciliationAlerts: boolean;
  securityAlerts: boolean;
  /** IANA time zone used to display dates. Stored times are UTC. */
  timezone: string;
  updatedAt: string | null;
};

export type OnboardingProfile = {
  businessName: string;
  legalName: string;
  tradingName: string | null;
  registrationNumber: string | null;
  businessType: string;
  industry: string | null;
  country: string;
  operatingCountries: string[];
  businessAddress: string | null;
  city: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  description: string | null;
  expectedMonthlyVolume: string | null;
  mainActivities: string | null;
};

export type BusinessOwnerProfile = {
  id: string;
  fullName: string;
  roles: string[];
  /** Basis points: 10000 = 100 %. */
  ownershipBasisPoints: number | null;
  countryOfResidence: string | null;
  isBeneficialOwner: boolean;
  createdAt: string;
  updatedAt: string;
};

export type VerificationEventEntry = {
  id: string;
  fromStatus: BusinessVerificationState | null;
  toStatus: BusinessVerificationState;
  actorType: "MERCHANT" | "REVIEWER" | "PROVIDER" | "SYSTEM";
  note: string | null;
  createdAt: string;
};

export type ReadinessCheck = {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
};

export type MerchantReadiness = {
  state: "READY" | "INCOMPLETE" | "UNDER_REVIEW" | "BLOCKED";
  /** Testnet demonstrations never move real value. Production readiness needs Mainnet payments to be approved and enabled. */
  mode: "testnet_demonstration" | "production";
  checks: ReadinessCheck[];
  summary: string;
};

export type ProviderSessionProfile = {
  id: string;
  provider: string;
  status: string;
  /** True for the development mock. A simulated result is never a real verification. */
  simulated: boolean;
  resultSummary: string | null;
  createdAt: string;
};

export type OnboardingStatus = {
  businessId: string;
  verificationStatus: BusinessVerificationState;
  editable: boolean;
  emailVerified: boolean;
  profile: OnboardingProfile;
  missingProfileFields: string[];
  requiredDocuments: string[];
  missingDocuments: string[];
  documents: VerificationDocumentProfile[];
  owners: BusinessOwnerProfile[];
  ownershipBasisPointsTotal: number;
  rejectionReason: string | null;
  requestedInformation: string | null;
  providerSessions: ProviderSessionProfile[];
  readiness: MerchantReadiness;
};

export type ExchangeRateEntry = {
  id: string;
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal string: quote-currency units per one base-currency unit. */
  rate: string;
  provider: string;
  /** True for mock rates. A simulated rate is never a market rate. */
  simulated: boolean;
  sourceReference: string | null;
  effectiveAt: string;
  expiresAt: string;
  /** ACTIVE, EXPIRED (derived from expiresAt) or REVOKED. */
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
  revocationReason: string | null;
  createdAt: string;
};

export type ExchangeProviderInfo = {
  name: string;
  simulated: boolean;
  available: boolean;
  detail: string;
};

export type ExchangeQuoteRecord = {
  id: string;
  businessId: string;
  purpose: "PREVIEW" | "PAYMENT" | "PAYOUT";
  invoiceId: string | null;
  sourceCurrency: string;
  targetCurrency: string;
  /** Decimal strings in each currency's own precision. */
  sourceAmount: string;
  exchangeRate: string;
  exchangeRateId: string;
  rateEffectiveAt: string;
  targetAmount: string;
  feeBasisPoints: number;
  feeAmount: string;
  totalAmount: string;
  provider: string;
  simulated: boolean;
  expiresAt: string;
  /** ACTIVE, EXPIRED (derived), USED or CANCELLED. */
  status: "ACTIVE" | "EXPIRED" | "USED" | "CANCELLED";
  usedAt: string | null;
  createdAt: string;
};

export type CurrencyAmount = { currency: string; amount: string; count: number };

/** Per-currency totals. Amounts in different currencies are never added together. */
export type CurrencySummary = {
  businessId: string;
  invoices: Array<CurrencyAmount & { status: string }>;
  payments: Array<{ asset: string; network: string; currency: string | null; amount: string; count: number }>;
  settlements: Array<CurrencyAmount & { status: string }>;
  quotes: Array<{ status: string; count: number }>;
};

// Risk monitoring. Returned only by /api/admin routes to risk reviewers and platform administrators.

export type RiskFactorEntry = import("@suitrade/shared").RiskFactor;

export type RiskAssessmentRecord = {
  id: string;
  businessId: string;
  businessName: string;
  assessmentType: import("@suitrade/shared").AssessmentType;
  paymentId: string | null;
  paymentReference: string | null;
  settlementId: string | null;
  walletAddress: string | null;
  riskScore: number;
  riskLevel: import("@suitrade/shared").RiskLevel;
  riskFactors: RiskFactorEntry[];
  /** Checks that could not run. They are never counted as clean. */
  incompleteChecks: string[];
  assessmentStatus: import("@suitrade/shared").AssessmentStatus;
  thresholds: import("@suitrade/shared").RiskThresholds;
  supersedesId: string | null;
  triggeredBy: "SYSTEM" | "REVIEWER";
  reason: string | null;
  assessedAt: string;
  createdAt: string;
};

export type RiskAlertRecord = {
  id: string;
  businessId: string;
  businessName: string;
  assessmentId: string | null;
  paymentId: string | null;
  paymentReference: string | null;
  settlementId: string | null;
  screeningResultId: string | null;
  ruleId: string | null;
  alertType: string;
  severity: import("@suitrade/shared").RiskLevel;
  description: string;
  status: import("@suitrade/shared").AlertStatus;
  assignedTo: { id: string; fullName: string } | null;
  caseId: string | null;
  resolvedAt: string | null;
  resolutionReason: string | null;
  createdAt: string;
};

export type RiskCaseHistoryEntry = {
  id: string;
  actor: { id: string; fullName: string } | null;
  action: string;
  previousStatus: string | null;
  newStatus: string | null;
  notes: string | null;
  createdAt: string;
};

export type RiskCaseRecord = {
  id: string;
  businessId: string;
  businessName: string;
  alertId: string;
  alert: Pick<RiskAlertRecord, "id" | "alertType" | "severity" | "description" | "status">;
  caseStatus: import("@suitrade/shared").CaseStatus;
  assignedReviewer: { id: string; fullName: string } | null;
  reviewNotes: string | null;
  decision: import("@suitrade/shared").CaseDecision | null;
  decisionReason: string | null;
  dueAt: string;
  overdue: boolean;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  history?: RiskCaseHistoryEntry[];
};

export type RiskRuleRecord = {
  id: string;
  ruleName: string;
  description: string;
  ruleType: import("@suitrade/shared").RuleType;
  configuration: Record<string, unknown>;
  severity: import("@suitrade/shared").RiskLevel;
  scoreWeight: number;
  enabled: boolean;
  version: number;
  appliesTo: readonly import("@suitrade/shared").AssessmentType[];
  createdAt: string;
  updatedAt: string;
};

export type ScreeningResultRecord = {
  id: string;
  businessId: string | null;
  businessName: string | null;
  subjectType: "BUSINESS" | "BENEFICIAL_OWNER" | "WALLET" | "TRANSACTION";
  subjectLabel: string;
  checkType: "SANCTIONS" | "WALLET_RISK";
  provider: string;
  simulated: boolean;
  outcome: import("@suitrade/shared").ScreeningOutcomeCode;
  providerReference: string | null;
  summary: string;
  details: Record<string, unknown>;
  screenedAt: string;
  reviewDecision: import("@suitrade/shared").ScreeningReviewDecision | null;
  reviewReason: string | null;
  reviewedBy: { id: string; fullName: string } | null;
  reviewedAt: string | null;
};

export type RiskProviderStatus = { name: string; simulated: boolean; available: boolean; detail: string };

export type RiskSummary = {
  openAlertsBySeverity: Record<import("@suitrade/shared").RiskLevel, number>;
  alertsByStatus: Record<import("@suitrade/shared").AlertStatus, number>;
  casesByStatus: Record<import("@suitrade/shared").CaseStatus, number>;
  overdueCases: number;
  unassignedCases: number;
  myOpenCases: number;
  paymentsUnderReview: number;
  businessesRequiringReview: Array<{ businessId: string; businessName: string; openAlerts: number; highestSeverity: import("@suitrade/shared").RiskLevel }>;
  resolution: { resolved: number; falsePositive: number; closed: number; decisions: Record<import("@suitrade/shared").CaseDecision, number> };
  screeningPendingReview: number;
  providers: { screening: RiskProviderStatus; walletRisk: RiskProviderStatus };
  policy: { thresholds: import("@suitrade/shared").RiskThresholds; payoutHoldLevels: import("@suitrade/shared").RiskLevel[]; alertMinimumSeverity: import("@suitrade/shared").RiskLevel; screeningRequiredForPayout: boolean; caseReviewHours: number };
};

export type PayoutAuthorization = {
  allowed: boolean;
  /** Stable codes only. Merchant-facing callers must not show these details. */
  holds: Array<{ code: string; detail: string }>;
};

// ---------------------------------------------------------------- disputes and refunds

/** Amounts are exact decimal strings in the paid asset's units, plus base units as a string. */
export type AssetAmount = { amount: string; amountBase: string; assetType: string; currency: string | null; decimals: number };

export type RefundBalanceView = {
  original: AssetAmount;
  refunded: AssetAmount;
  reserved: AssetAmount;
  remaining: AssetAmount;
};

export type SettlementRefundView = {
  status: string;
  /** The amount the settlement was priced on: the payment minus refunds completed before it. */
  sourceAmountBase: string;
  /** A completed fiat payout is never reversed by a blockchain refund. */
  payoutCompleted: boolean;
  /** True when settled + refunded exceeds the original payment, which needs a manual recovery review. */
  needsRecoveryReview: boolean;
} | null;

export type RefundablePayment = {
  id: string;
  reference: string;
  businessId: string;
  businessName: string;
  invoiceId: string;
  invoiceNumber: string;
  network: string;
  confirmedAt: string | null;
  senderAddress: string | null;
  balance: RefundBalanceView;
  settlement: SettlementRefundView;
  /** Why a new refund cannot be requested now, if it cannot. Safe to show to the merchant. */
  refundBlockedReason: string | null;
};

export type DisputeEventRecord = {
  id: string;
  kind: string;
  visibility: "MERCHANT" | "INTERNAL";
  fromStatus: string | null;
  toStatus: string | null;
  message: string | null;
  /** Merchants see "SuiTrade review team" for reviewer actions, never the reviewer's name. */
  actorName: string | null;
  createdAt: string;
};

export type DisputeEvidenceRecord = {
  id: string;
  fileName: string;
  fileType: string;
  sizeBytes: number;
  uploadedByName: string | null;
  uploadedByReviewer: boolean;
  uploadedAt: string;
};

export type DisputeRecord = {
  id: string;
  disputeReference: string;
  businessId: string;
  businessName: string;
  paymentId: string;
  paymentReference: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  disputeType: string;
  description: string;
  status: string;
  priority: string;
  openedByName: string | null;
  /** Reviewer views only. */
  assignedReviewer: { id: string; fullName: string } | null;
  resolution: string | null;
  resolutionNotes: string | null;
  openedAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  updatedAt: string;
};

export type DisputeDetail = DisputeRecord & {
  events: DisputeEventRecord[];
  evidence: DisputeEvidenceRecord[];
  payment: RefundablePayment;
  refunds: RefundRecord[];
};

export type RefundHistoryEntry = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string | null;
  actorName: string | null;
  createdAt: string;
};

export type RefundRecord = {
  id: string;
  refundReference: string;
  businessId: string;
  businessName: string;
  paymentId: string;
  paymentReference: string;
  disputeId: string | null;
  refundType: string;
  requested: AssetAmount;
  network: string;
  sourceAddress: string;
  destinationAddress: string;
  destinationIsOriginalSender: boolean;
  reason: string;
  status: string;
  initiatedBy: { id: string; fullName: string } | null;
  approvedBy: { id: string; fullName: string } | null;
  approvedAt: string | null;
  platformApprovalRequired: boolean;
  platformApproved: boolean;
  platformApprovedAt: string | null;
  rejectionReason: string | null;
  provider: string | null;
  simulated: boolean;
  blockchainTransactionDigest: string | null;
  verifiedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type RefundDetail = RefundRecord & {
  history: RefundHistoryEntry[];
  payment: RefundablePayment;
  /** What the viewer may do now, decided by the API. */
  actions: { approve: boolean; reject: boolean; cancel: boolean; execute: boolean; submitTransaction: boolean; verify: boolean };
};

/** Returned by execute: what the merchant's own wallet must sign. */
export type RefundSigningInstruction = {
  refundId: string;
  refundReference: string;
  network: string;
  sender: string;
  recipient: string;
  coinType: string;
  amountBase: string;
  amount: string;
  provider: string;
  simulated: boolean;
  /** Mock provider only: the simulated digest the "wallet" produced. */
  simulatedDigest: string | null;
};

export type DisputeReport = {
  from: string | null;
  to: string | null;
  total: number;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
  byResolution: Record<string, number>;
  decided: number;
  averageHoursToDecision: number | null;
  escalated: number;
  refundsLinked: number;
  refundsCompleted: number;
};

// ---------------------------------------------------------------- merchant API (Step 22)

export type ApiKeyRecord = {
  id: string;
  businessId: string;
  name: string;
  /** Public part of the key, such as sk_test_Ab12Cd34Ef56. Never the secret. */
  keyPrefix: string;
  environment: "TEST" | "LIVE";
  permissions: string[];
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
  /** LIVE keys are refused on every request in this release. */
  usable: boolean;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  rotatedFromId: string | null;
  createdBy: string | null;
  createdAt: string;
};

/** Returned once, when a key is created or rotated. The full key is not stored. */
export type CreatedApiKey = { apiKey: ApiKeyRecord; secret: string };

export type SandboxBusinessView = {
  id: string;
  name: string;
  parentBusinessId: string;
  createdAt: string;
};

export type WebhookEndpointRecord = {
  id: string;
  businessId: string;
  environment: "TEST" | "LIVE";
  url: string;
  description: string | null;
  events: string[];
  status: "ACTIVE" | "DISABLED";
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  /** True while deliveries are also signed with the secret this endpoint had before rotation. */
  previousSecretActiveUntil: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreatedWebhookEndpoint = { endpoint: WebhookEndpointRecord; signingSecret: string };

export type WebhookDeliveryRecord = {
  id: string;
  eventId: string;
  eventType: string;
  simulated: boolean;
  endpointId: string;
  endpointUrl: string;
  deliveryStatus: "PENDING" | "DELIVERING" | "DELIVERED" | "FAILED" | "EXHAUSTED";
  attemptCount: number;
  responseStatus: number | null;
  responseBodySummary: string | null;
  lastError: string | null;
  nextRetryAt: string | null;
  lastAttemptAt: string | null;
  createdAt: string;
};

export type WebhookTestResult = {
  delivered: boolean;
  responseStatus: number | null;
  error: string | null;
  durationMs: number;
};

export type ApiUsageSummary = {
  since: string;
  requests: number;
  errors: number;
  rateLimited: number;
  byRoute: Array<{ method: string; route: string; requests: number; errors: number }>;
  byKey: Array<{ keyPrefix: string; environment: string; requests: number; rateLimited: number }>;
  recent: Array<{ method: string; route: string; statusCode: number; errorCode: string | null; durationMs: number; keyPrefix: string | null; createdAt: string }>;
};

export type AdminApiMonitoring = {
  since: string;
  requests: number;
  errors: number;
  rateLimited: number;
  rejectedAuth: number;
  keysCreated: number;
  keysRevoked: number;
  activeKeys: { TEST: number; LIVE: number };
  deliveries: Record<string, number>;
  retryQueue: number;
  exhausted: number;
  endpoints: Array<{ id: string; businessName: string; environment: string; host: string; status: string; consecutiveFailures: number; lastFailureAt: string | null; lastSuccessAt: string | null }>;
  topBusinesses: Array<{ businessId: string; businessName: string; requests: number; rateLimited: number; errors: number }>;
  suspicious: Array<{ kind: string; detail: string; businessName: string | null; keyPrefix: string | null; count: number }>;
};
