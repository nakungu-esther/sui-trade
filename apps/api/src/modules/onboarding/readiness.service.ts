import { requiredDocumentsFor } from "@suitrade/shared";
import type { MerchantReadiness, ReadinessCheck } from "@suitrade/types";
import { env } from "../../config/env";
import { usableAssets } from "../../lib/assets";
import { identityProvider, screeningProvider } from "../../lib/compliance/providers";
import { paymentAvailability } from "../../lib/payment-availability";
import { prisma } from "../../lib/prisma";

/**
 * Whether a merchant can accept payments, worked out on the server from stored state and server
 * configuration only. Nothing the browser sends can change the result.
 *
 * Testnet demonstration: Testnet tokens have no value; READY means the merchant can run demo
 * payments. Production: Mainnet payments must be approved and enabled by the operator. Neither
 * mode says anything about licensing or regulatory compliance.
 */
export async function merchantReadiness(businessId: string, userId: string): Promise<MerchantReadiness> {
  const production = env.appEnv === "production" && env.suiNetwork === "mainnet" && env.mainnetPaymentsEnabled;
  const mode: MerchantReadiness["mode"] = production ? "production" : "testnet_demonstration";
  const network = env.suiNetwork;

  const [user, business, owners, wallets, assets, availability, latest] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true, emailVerifiedAt: true } }),
    prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { verificationStatus: true, country: true } }),
    prisma.businessOwner.count({ where: { businessId, removedAt: null } }),
    prisma.wallet.count({ where: { businessId, network, isVerified: true } }),
    usableAssets(network),
    paymentAvailability(),
    prisma.businessVerification.findFirst({ where: { businessId }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } }),
  ]);
  const attached = latest && latest.status !== "REJECTED" ? [{ verificationId: latest.id }] : [];
  const documents = await prisma.verificationDocument.findMany({
    where: { businessId, uploadedAt: { not: null }, scanStatus: { notIn: ["INFECTED", "FAILED"] }, OR: [{ verificationId: null }, ...attached] },
    select: { category: true },
  });
  const present = new Set(documents.map((document) => document.category));
  const missingDocuments = requiredDocumentsFor(business.country).filter((category) => !present.has(category));
  const status = business.verificationStatus;

  // Whether providers are configured, not a fresh check: readiness is read often and must not
  // trigger paid or rate-limited provider calls.
  // A simulated provider does not count: mock screening is for development only.
  const compliance =
    identityProvider().name !== "not-configured" && screeningProvider().name !== "not-configured" && !screeningProvider().simulated;

  const checks: ReadinessCheck[] = [
    {
      key: "account_active",
      label: "Account active",
      passed: user.status === "ACTIVE",
      detail: user.status === "ACTIVE" ? "Your account is active." : "Your account is not active.",
    },
    {
      key: "email_verified",
      label: "Email confirmed",
      passed: user.emailVerifiedAt !== null,
      detail: user.emailVerifiedAt ? "Your email address is confirmed." : "Confirm your email address from the link we sent.",
    },
    {
      key: "business_approved",
      label: "Business verification approved",
      passed: status === "APPROVED",
      detail:
        status === "APPROVED"
          ? "A SuiTrade Africa reviewer approved the business details after manual review."
          : `Verification status: ${status.replaceAll("_", " ").toLowerCase()}.`,
    },
    {
      key: "documents",
      label: "Required documents uploaded",
      passed: missingDocuments.length === 0,
      detail: missingDocuments.length === 0 ? "All requested documents are uploaded." : `Missing: ${missingDocuments.join(", ")}.`,
    },
    {
      key: "owners",
      label: "Owners and directors listed",
      passed: owners > 0,
      detail: owners > 0 ? `${owners} listed.` : "List at least one owner, director or signatory.",
    },
    {
      key: "wallet",
      label: `Verified wallet on ${network}`,
      passed: wallets > 0,
      detail:
        wallets > 0
          ? `A wallet on ${network} passed the signed-message ownership check.`
          : `Add a ${network} wallet and sign the ownership challenge. Connecting a wallet alone does not prove ownership.`,
    },
    {
      key: "assets",
      label: "Approved settlement asset",
      passed: assets.length > 0,
      detail: assets.length > 0 ? `Accepted: ${assets.map((asset) => asset.symbol).join(", ")}.` : `No asset is approved on ${network} yet.`,
    },
    {
      key: "payments_enabled",
      label: "Payments enabled by the platform",
      passed: availability.enabled,
      detail: availability.enabled ? `Payments are enabled on ${network}.` : (availability.reason ?? "Payments are unavailable."),
    },
    {
      key: "compliance_checks",
      label: "Automated identity and sanctions checks",
      // Not required for a Testnet demonstration, where no real value moves. Required for production.
      passed: compliance || !production,
      detail: compliance
        ? "Configured providers ran their checks."
        : production
          ? "No identity or sanctions screening provider is configured. Production payments cannot start."
          : "Not performed: no provider is configured. Not required for a Testnet demonstration.",
    },
  ];

  let state: MerchantReadiness["state"];
  if (user.status !== "ACTIVE" || status === "REJECTED" || availability.killSwitchEngaged) state = "BLOCKED";
  else if (status === "SUBMITTED" || status === "UNDER_REVIEW") state = "UNDER_REVIEW";
  else if (checks.every((check) => check.passed)) state = "READY";
  else state = "INCOMPLETE";

  const summary =
    state === "READY"
      ? mode === "production"
        ? "Ready to accept payments on Mainnet."
        : `Ready for Testnet demonstration payments on ${network}. Testnet tokens have no monetary value.`
      : state === "UNDER_REVIEW"
        ? "Your business is waiting for or under manual review."
        : state === "BLOCKED"
          ? "Payments are blocked. See the checks below."
          : "Complete the remaining steps below.";
  return { state, mode, checks, summary };
}
