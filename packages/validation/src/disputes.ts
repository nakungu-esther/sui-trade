import { disputePriorities, disputeResolutions, disputeStatuses, disputeTypes, refundStatuses, refundTypes } from "@suitrade/shared";
import { z } from "zod";

const reason = z.string().trim().min(10, { error: "Give a reason of at least 10 characters" }).max(2000);
const message = z.string().trim().min(2, { error: "Write a message" }).max(4000);
const isoDate = z.iso.datetime({ offset: true }).or(z.iso.date());
const suiAddress = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^0x[0-9a-f]{64}$/, { error: "Enter a full Sui address (0x followed by 64 hex characters)" });

/** Amounts travel as decimal strings in the paid asset's units, never as JavaScript numbers. */
const decimalAmount = z
  .string()
  .trim()
  .regex(/^\d{1,24}(\.\d{1,18})?$/, { error: "Enter a positive decimal amount without commas or exponents" });

export const createDisputeSchema = z.strictObject({
  paymentId: z.uuid(),
  disputeType: z.enum(disputeTypes),
  description: z.string().trim().min(10, { error: "Describe the problem in at least 10 characters" }).max(4000),
});

export const disputeResponseSchema = z.strictObject({ message });

export const disputeQuerySchema = z.object({
  businessId: z.uuid().optional(),
  status: z.enum(disputeStatuses).optional(),
  paymentId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const adminDisputeQuerySchema = z.object({
  businessId: z.uuid().optional(),
  status: z.enum(disputeStatuses).optional(),
  disputeType: z.enum(disputeTypes).optional(),
  priority: z.enum(disputePriorities).optional(),
  assignedToMe: z.enum(["true", "false"]).optional(),
  reference: z.string().trim().max(80).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const disputeReportQuerySchema = z.object({ from: isoDate.optional(), to: isoDate.optional() });

export const assignDisputeSchema = z.strictObject({ reviewerId: z.uuid(), reason: reason.optional() });
export const requestDisputeInformationSchema = z.strictObject({ message });
export const disputeNoteSchema = z.strictObject({ note: message });
export const escalateDisputeSchema = z.strictObject({ reason });
export const resolveDisputeSchema = z.strictObject({
  outcome: z.enum(["RESOLVED", "REJECTED"]),
  resolution: z.enum(disputeResolutions),
  /** Shown to the merchant. */
  notes: reason,
});
export const closeDisputeSchema = z.strictObject({ reason: reason.optional() });

export const createRefundSchema = z
  .strictObject({
    paymentId: z.uuid(),
    disputeId: z.uuid().optional(),
    refundType: z.enum(refundTypes),
    /** Required for PARTIAL. For FULL it may be omitted; if given it must equal the payment amount. */
    amount: decimalAmount.optional(),
    /** Defaults to the original payer's address. Any other address needs platform approval. */
    destinationAddress: suiAddress.optional(),
    reason,
  })
  .refine((value) => value.refundType === "FULL" || value.amount !== undefined, {
    error: "Enter the amount to refund",
    path: ["amount"],
  });

export const refundQuerySchema = z.object({
  businessId: z.uuid().optional(),
  paymentId: z.uuid().optional(),
  status: z.enum(refundStatuses).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const adminRefundQuerySchema = z.object({
  businessId: z.uuid().optional(),
  status: z.enum(refundStatuses).optional(),
  awaitingPlatformApproval: z.enum(["true", "false"]).optional(),
  reference: z.string().trim().max(80).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const rejectRefundSchema = z.strictObject({ reason });
export const cancelRefundSchema = z.strictObject({ reason });
export const approveRefundSchema = z.strictObject({ note: z.string().trim().max(2000).optional() });
export const submitRefundTransactionSchema = z.strictObject({
  transactionDigest: z.string().trim().min(8).max(100),
});

export type CreateDisputeInput = z.infer<typeof createDisputeSchema>;
export type DisputeQuery = z.infer<typeof disputeQuerySchema>;
export type AdminDisputeQuery = z.infer<typeof adminDisputeQuerySchema>;
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;
export type CreateRefundInput = z.infer<typeof createRefundSchema>;
export type RefundQuery = z.infer<typeof refundQuerySchema>;
export type AdminRefundQuery = z.infer<typeof adminRefundQuerySchema>;
