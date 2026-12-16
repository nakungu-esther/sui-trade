import type { InvoiceStatus, PaymentStatus, SettlementStatus } from "./statuses";

export class InvalidTransitionError extends Error {
  readonly entity: string;
  readonly from: string;
  readonly to: string;

  constructor(entity: string, from: string, to: string) {
    super(`Cannot change ${entity} from ${from} to ${to}`);
    this.name = "InvalidTransitionError";
    this.entity = entity;
    this.from = from;
    this.to = to;
  }
}

type Graph<S extends string> = { readonly [K in S]: readonly S[] };

export const invoiceTransitions = {
  DRAFT: ["ISSUED", "CANCELLED"],
  ISSUED: ["PARTIALLY_PAID", "PAID", "EXPIRED", "CANCELLED"],
  PARTIALLY_PAID: ["PAID", "EXPIRED"],
  PAID: [],
  EXPIRED: [],
  CANCELLED: [],
} as const satisfies Graph<InvoiceStatus>;

export const paymentTransitions = {
  CREATED: ["PENDING", "EXPIRED", "FAILED"],
  PENDING: ["CONFIRMING", "EXPIRED", "FAILED"],
  CONFIRMING: ["CONFIRMED", "FAILED"],
  CONFIRMED: [],
  FAILED: [],
  EXPIRED: [],
} as const satisfies Graph<PaymentStatus>;

/**
 * COMPLETED is only a legal edge from PROCESSING.
 * The settlement service must still require provider confirmation before using it.
 * A successful on-chain payment is not a reason to follow this edge.
 */
export const settlementTransitions = {
  NOT_REQUESTED: ["QUOTE_PENDING", "CANCELLED"],
  QUOTE_PENDING: ["QUOTED", "FAILED", "CANCELLED"],
  QUOTED: ["PROCESSING", "QUOTE_PENDING", "CANCELLED"],
  PROCESSING: ["COMPLETED", "FAILED"],
  COMPLETED: [],
  FAILED: ["QUOTE_PENDING"],
  CANCELLED: [],
} as const satisfies Graph<SettlementStatus>;

export function canTransition<S extends string>(graph: Graph<S>, from: S, to: S): boolean {
  return graph[from].includes(to);
}

export function assertTransition<S extends string>(
  entity: string,
  graph: Graph<S>,
  from: S,
  to: S,
): void {
  if (!canTransition(graph, from, to)) {
    throw new InvalidTransitionError(entity, from, to);
  }
}
