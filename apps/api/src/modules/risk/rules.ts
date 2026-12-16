import type { AssessmentType, FactorOutcome, RuleType, ScreeningOutcomeCode, ScreeningReviewDecision } from "@suitrade/shared";
import type { RuleConfiguration } from "@suitrade/validation";

/**
 * Rule evaluators. Each one is a pure function of a loaded RiskContext and its validated
 * configuration, so it can be tested without a database. Explanations describe what was observed
 * and why review is suggested. They never state or imply wrongdoing.
 */

export type PaymentFact = {
  id: string;
  reference: string;
  status: string;
  amountBase: bigint;
  tokenType: string;
  senderAddress: string | null;
  invoiceId: string;
  createdAt: Date;
};

export type CheckFact = {
  id: string;
  checkType: "SANCTIONS" | "WALLET_RISK";
  outcome: ScreeningOutcomeCode;
  reviewDecision: ScreeningReviewDecision | null;
  simulated: boolean;
  summary: string;
};

export type RiskContext = {
  type: AssessmentType;
  /** Reference time for look-back windows: the payment's or settlement's creation time, else now. */
  at: Date;
  business: { id: string; country: string; verificationStatus: string };
  payment: (PaymentFact & { assetSupported: boolean; buyerCountry: string | null; network: string }) | null;
  settlement: { id: string; payoutCurrency: string | null; createdAt: Date } | null;
  /** The business's payments in the last 90 days up to `at`, including the current one. */
  payments: PaymentFact[];
  /** The business's settlements in the last 90 days up to `at`, including the current one. */
  settlements: Array<{ id: string; payoutCurrency: string | null; createdAt: Date }>;
  /** The business's audit events in the last 90 days up to `at`, limited to actions rules ask for. */
  auditEvents: Array<{ action: string; createdAt: Date }>;
  /** Latest sanctions screening of the business itself; null when it was never screened. */
  businessScreening: CheckFact | null;
  /** Checks of the wallet under assessment (paying wallet or screened wallet); null when not applicable. */
  walletChecks: CheckFact[] | null;
};

export type Evaluation = {
  outcome: FactorOutcome;
  explanation: string;
  evidence: Record<string, string | number | boolean | null>;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function within<T extends { createdAt: Date }>(items: T[], at: Date, ms: number): T[] {
  const from = at.getTime() - ms;
  return items.filter((item) => item.createdAt.getTime() > from && item.createdAt.getTime() <= at.getTime());
}

const na = (explanation: string): Evaluation => ({ outcome: "NOT_APPLICABLE", explanation, evidence: {} });

function changes(ctx: RiskContext, config: { windowDays: number; maxChanges: number; actions: string[] }, label: string): Evaluation {
  const events = within(ctx.auditEvents, ctx.at, config.windowDays * DAY).filter((event) => config.actions.includes(event.action));
  const evidence = { changes: events.length, windowDays: config.windowDays, configuredMaximum: config.maxChanges };
  return events.length > config.maxChanges
    ? { outcome: "TRIGGERED", explanation: `${events.length} ${label} in ${config.windowDays} days, above the configured maximum of ${config.maxChanges}. Review suggested.`, evidence }
    : { outcome: "NOT_TRIGGERED", explanation: `${events.length} ${label} in ${config.windowDays} days.`, evidence };
}

function checkSummary(check: CheckFact): string {
  return `${check.summary}${check.simulated ? " (SIMULATED)" : ""}`;
}

type Evaluators = { [T in RuleType]: (ctx: RiskContext, config: RuleConfiguration<T>) => Evaluation };

export const evaluators: Evaluators = {
  VELOCITY(ctx, config) {
    const recent = within(ctx.payments, ctx.at, config.windowMinutes * MINUTE);
    const evidence = { payments: recent.length, windowMinutes: config.windowMinutes, configuredMaximum: config.maxTransactions };
    return recent.length > config.maxTransactions
      ? { outcome: "TRIGGERED", explanation: `${recent.length} payments in ${config.windowMinutes} minutes, above the configured maximum of ${config.maxTransactions}. Review suggested.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: `${recent.length} payments in ${config.windowMinutes} minutes.`, evidence };
  },

  LARGE_AMOUNT(ctx, config) {
    const payment = ctx.payment;
    if (!payment) return na("No payment to compare.");
    const history = within(ctx.payments, ctx.at, config.lookbackDays * DAY).filter(
      (item) => item.id !== payment.id && item.status === "CONFIRMED" && item.tokenType === payment.tokenType,
    );
    if (history.length < config.minimumHistory) {
      return na(`Only ${history.length} earlier confirmed payments in this asset; the rule needs ${config.minimumHistory}.`);
    }
    const total = history.reduce((sum, item) => sum + item.amountBase, BigInt(0));
    const average = total / BigInt(history.length);
    // amount >= multiplier x average, compared without division so no rounding hides a match.
    const triggered = payment.amountBase * BigInt(history.length) >= BigInt(config.multiplier) * total;
    const evidence = { amountBase: payment.amountBase.toString(), averageBase: average.toString(), historyCount: history.length, multiplier: config.multiplier };
    return triggered
      ? { outcome: "TRIGGERED", explanation: `Payment is at least ${config.multiplier} times this business's average confirmed payment in the same asset (${history.length} payments). Review suggested.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: `Payment is below ${config.multiplier} times the average of ${history.length} earlier payments.`, evidence };
  },

  FAILED_ATTEMPTS(ctx, config) {
    const failed = within(ctx.payments, ctx.at, config.windowMinutes * MINUTE).filter((item) => item.status === "FAILED");
    const evidence = { failedPayments: failed.length, windowMinutes: config.windowMinutes, configuredMaximum: config.maxFailures };
    return failed.length > config.maxFailures
      ? { outcome: "TRIGGERED", explanation: `${failed.length} failed payments in ${config.windowMinutes} minutes, above the configured maximum of ${config.maxFailures}. Review suggested.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: `${failed.length} failed payments in ${config.windowMinutes} minutes.`, evidence };
  },

  WALLET_CHANGES(ctx, config) {
    return changes(ctx, config, "wallet changes");
  },

  PAYOUT_DESTINATION_CHANGES(ctx, config) {
    return changes(ctx, config, "payout destination changes");
  },

  DUPLICATE_TRANSACTION(ctx, config) {
    const payment = ctx.payment;
    if (!payment) return na("No payment to compare.");
    const sameInvoice = ctx.payments.filter((item) => item.id !== payment.id && item.invoiceId === payment.invoiceId && item.status === "CONFIRMED");
    const sameDetails = payment.senderAddress
      ? within(ctx.payments, ctx.at, config.windowMinutes * MINUTE).filter(
          (item) =>
            item.id !== payment.id &&
            item.senderAddress === payment.senderAddress &&
            item.tokenType === payment.tokenType &&
            item.amountBase === payment.amountBase &&
            item.status !== "FAILED" &&
            item.status !== "EXPIRED",
        )
      : [];
    const related = [...new Set([...sameInvoice, ...sameDetails].map((item) => item.reference))];
    const evidence = { sameInvoiceConfirmed: sameInvoice.length, sameSenderAmount: sameDetails.length, relatedReferences: related.slice(0, 10).join(", ") || null };
    if (related.length === 0) return { outcome: "NOT_TRIGGERED", explanation: "No other payment with the same invoice, or the same sender, asset and amount.", evidence };
    const reasons = [
      sameInvoice.length > 0 ? "the invoice already has another confirmed payment" : null,
      sameDetails.length > 0 ? `the same sender paid the same amount within ${config.windowMinutes} minutes` : null,
    ].filter(Boolean);
    return { outcome: "TRIGGERED", explanation: `Possible duplicate: ${reasons.join(" and ")}. It may be a legitimate repeat payment; review suggested.`, evidence };
  },

  UNSUPPORTED_ASSET(ctx) {
    const payment = ctx.payment;
    if (!payment) return na("No payment to check.");
    const evidence = { tokenType: payment.tokenType, network: payment.network };
    return payment.assetSupported
      ? { outcome: "NOT_TRIGGERED", explanation: "The asset is an enabled entry in the supported asset registry.", evidence }
      : { outcome: "TRIGGERED", explanation: "The paid asset is not an enabled, registered asset for this network. Review suggested.", evidence };
  },

  FREQUENCY_CHANGE(ctx, config) {
    const recent = within(ctx.payments, ctx.at, config.recentDays * DAY).length;
    const baselineEnd = new Date(ctx.at.getTime() - config.recentDays * DAY);
    const baseline = within(ctx.payments, baselineEnd, config.baselineDays * DAY).length;
    const evidence = { recentPayments: recent, recentDays: config.recentDays, baselinePayments: baseline, baselineDays: config.baselineDays, multiplier: config.multiplier };
    if (baseline === 0) return { outcome: "NOT_APPLICABLE", explanation: "No baseline activity to compare against.", evidence };
    if (recent < config.minimumRecent) return { outcome: "NOT_TRIGGERED", explanation: `${recent} payments in the last ${config.recentDays} days, below the minimum of ${config.minimumRecent} the rule considers.`, evidence };
    // Daily rates compared without division: recent/recentDays >= multiplier x baseline/baselineDays.
    const triggered = recent * config.baselineDays >= config.multiplier * baseline * config.recentDays;
    return triggered
      ? { outcome: "TRIGGERED", explanation: `Payments per day in the last ${config.recentDays} days are at least ${config.multiplier} times the previous ${config.baselineDays} days. Review suggested.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: "Payment frequency is within the configured range of the baseline.", evidence };
  },

  REPEATED_AMOUNT(ctx, config) {
    const payment = ctx.payment;
    if (!payment) return na("No payment to compare.");
    const same = within(ctx.payments, ctx.at, config.windowDays * DAY).filter(
      (item) => item.tokenType === payment.tokenType && item.amountBase === payment.amountBase && item.status !== "FAILED",
    );
    const evidence = { occurrences: same.length, windowDays: config.windowDays, configuredMinimum: config.minOccurrences, amountBase: payment.amountBase.toString() };
    return same.length >= config.minOccurrences
      ? { outcome: "TRIGGERED", explanation: `The same amount was paid ${same.length} times in ${config.windowDays} days (review threshold ${config.minOccurrences}). Repeated amounts are often legitimate; review suggested.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: `The same amount was paid ${same.length} times in ${config.windowDays} days.`, evidence };
  },

  UNEXPECTED_SETTLEMENT(ctx, config) {
    const settlement = ctx.settlement;
    if (!settlement) return na("No settlement to check.");
    const today = within(ctx.settlements, ctx.at, DAY);
    const earlier = ctx.settlements.filter((item) => item.id !== settlement.id && item.createdAt.getTime() <= ctx.at.getTime());
    const newCurrency =
      config.flagNewPayoutCurrency &&
      earlier.length >= config.minimumHistory &&
      !earlier.some((item) => item.payoutCurrency === settlement.payoutCurrency);
    const tooMany = today.length > config.maxSettlementsPerDay;
    const evidence = { settlementsLast24h: today.length, configuredMaximum: config.maxSettlementsPerDay, payoutCurrency: settlement.payoutCurrency, newPayoutCurrency: newCurrency, earlierSettlements: earlier.length };
    if (!tooMany && !newCurrency) return { outcome: "NOT_TRIGGERED", explanation: "Settlement activity matches the business's history.", evidence };
    const reasons = [
      tooMany ? `${today.length} settlements in 24 hours, above the configured maximum of ${config.maxSettlementsPerDay}` : null,
      newCurrency ? `payout currency ${settlement.payoutCurrency ?? "unknown"} was not used in ${earlier.length} earlier settlements` : null,
    ].filter(Boolean);
    return { outcome: "TRIGGERED", explanation: `Unexpected settlement activity: ${reasons.join("; ")}. Review suggested.`, evidence };
  },

  VERIFICATION_STATUS(ctx) {
    const evidence = { verificationStatus: ctx.business.verificationStatus };
    return ctx.business.verificationStatus === "APPROVED"
      ? { outcome: "NOT_TRIGGERED", explanation: "The business passed manual verification review.", evidence }
      : { outcome: "TRIGGERED", explanation: `The business has not completed verification review (status ${ctx.business.verificationStatus}).`, evidence };
  },

  COUNTRY_RISK(ctx, config) {
    if (config.countries.length === 0) return na("No countries are configured for review.");
    const countries = [ctx.business.country, ctx.payment?.buyerCountry ?? null].filter((code): code is string => Boolean(code));
    const matched = [...new Set(countries.filter((code) => config.countries.includes(code)))];
    const evidence = { matchedCountries: matched.join(", ") || null, listSource: config.source };
    return matched.length > 0
      ? { outcome: "TRIGGERED", explanation: `Involves ${matched.join(", ")}, which the platform's configured review list includes (source: ${config.source}). This is a platform policy, not a finding about the business.`, evidence }
      : { outcome: "NOT_TRIGGERED", explanation: "No involved country is on the configured review list.", evidence };
  },

  WALLET_RISK(ctx) {
    const checks = ctx.walletChecks;
    if (!checks) return na("No wallet to check.");
    // Indicators count until a reviewer marks them a false positive; a confirmed match always counts.
    const flagged = checks.filter(
      (check) => check.reviewDecision === "CONFIRMED_MATCH" || (check.outcome === "POTENTIAL_MATCH" && check.reviewDecision === null),
    );
    const open = checks.filter((check) => check.outcome === "UNAVAILABLE" || (check.outcome === "INCONCLUSIVE" && check.reviewDecision === null));
    const evidence = { checks: checks.length, checkIds: checks.map((check) => check.id).join(", ") || null };
    if (flagged.length > 0) {
      return { outcome: "TRIGGERED", explanation: `Wallet check reported indicators for review: ${flagged.map(checkSummary).join("; ")}. Not a confirmed finding unless a reviewer confirmed it.`, evidence: { ...evidence, screeningResultId: flagged[0]!.id } };
    }
    if (checks.length === 0 || open.length > 0) {
      return { outcome: "UNAVAILABLE", explanation: checks.length === 0 ? "The wallet was not checked." : `Wallet check could not complete: ${open.map(checkSummary).join("; ")}.`, evidence };
    }
    return { outcome: "NOT_TRIGGERED", explanation: "Wallet checks reported no indicators.", evidence };
  },

  SCREENING(ctx) {
    const check = ctx.businessScreening;
    if (!check) return { outcome: "UNAVAILABLE", explanation: "The business has not been screened.", evidence: {} };
    const evidence = { screeningResultId: check.id, outcome: check.outcome, reviewDecision: check.reviewDecision, simulated: check.simulated };
    if (check.reviewDecision === "CONFIRMED_MATCH") {
      return { outcome: "TRIGGERED", explanation: `A reviewer confirmed a screening match: ${checkSummary(check)}.`, evidence };
    }
    if (check.reviewDecision === "FALSE_POSITIVE" || check.outcome === "CLEAR") {
      return { outcome: "NOT_TRIGGERED", explanation: check.outcome === "CLEAR" ? `Latest screening is clear${check.simulated ? " (SIMULATED)" : ""}.` : "A reviewer marked the latest screening result a false positive.", evidence };
    }
    if (check.outcome === "POTENTIAL_MATCH") {
      return { outcome: "TRIGGERED", explanation: `Potential screening match awaiting review: ${checkSummary(check)}. A potential match is not a confirmed match.`, evidence };
    }
    return { outcome: "UNAVAILABLE", explanation: `Latest screening could not complete: ${checkSummary(check)}.`, evidence };
  },
};
