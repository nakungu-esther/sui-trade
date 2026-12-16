import { z } from "zod";
import { emailSchema } from "./auth";


const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Use a YYYY-MM-DD date" });
const moneySchema = z.string().trim().regex(/^\d+(?:\.\d+)?$/, { error: "Enter an amount using digits only" });

const lineSchema = z.strictObject({
  description: z.string().trim().min(1, { error: "Enter a line description" }).max(240),
  quantity: moneySchema,
  unitPrice: moneySchema,
});

const invoiceFields = z.strictObject({
    businessId: z.uuid({ error: "Choose a business" }),
    invoiceNumber: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, { error: "Use letters, numbers, and dashes" }),
    buyerName: z.string().trim().min(2).max(160),
    buyerEmail: emailSchema,
    buyerCompany: z.string().trim().max(160).optional().transform((value) => value || undefined),
    buyerCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, { error: "Use a two-letter country code" }),
    buyerAddress: z.string().trim().max(240).optional().transform((value) => value || undefined),
    issueDate: dateSchema,
    dueDate: dateSchema,
    // Format only. The API checks the code against the currency registry (enabled, FIAT).
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, { error: "Choose a currency" }),
    items: z.array(lineSchema).min(1).max(50),
    tax: moneySchema,
    discount: moneySchema,
    notes: z.string().trim().max(1000).optional().transform((value) => value || undefined),
    terms: z.string().trim().max(1000).optional().transform((value) => value || undefined),
  });

const dueDateOrder = (value: { dueDate: string; issueDate: string }) => value.dueDate >= value.issueDate;

export const invoiceBodySchema = invoiceFields.refine(dueDateOrder, {
  path: ["dueDate"],
  error: "The due date cannot be before the issue date",
});

export const updateInvoiceSchema = invoiceFields.omit({ businessId: true }).refine(dueDateOrder, {
  path: ["dueDate"],
  error: "The due date cannot be before the issue date",
});

export const invoiceListQuerySchema = z.object({
  businessId: z.uuid().optional(),
  status: z.enum(["DRAFT", "ISSUED", "EXPIRED", "CANCELLED", "PARTIALLY_PAID", "PAID"]).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type InvoiceBody = z.infer<typeof invoiceBodySchema>;
export type UpdateInvoiceBody = z.infer<typeof updateInvoiceSchema>;
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
