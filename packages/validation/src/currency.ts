import { z } from "zod";

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{2,9}$/, { error: "Use a currency code such as UGX or USD" });

/** Decimal string. Amounts never travel as JSON numbers, so they never pass through a float. */
const decimalString = (message: string) => z.string().trim().regex(/^\d{1,24}(?:\.\d{1,18})?$/, { error: message });

export const currencyCodeSchema = codeSchema;

export const exchangeRateQuerySchema = z.object({
  base: codeSchema.optional(),
  quote: codeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Platform administrators record a rate from a named source. The server rejects zero and negative rates. */
export const manualExchangeRateSchema = z.strictObject({
  baseCurrency: codeSchema,
  quoteCurrency: codeSchema,
  rate: decimalString("Enter the rate as a positive decimal number"),
  sourceReference: z.string().trim().min(3).max(200),
  effectiveAt: z.iso.datetime({ offset: true }).optional(),
  expiresAt: z.iso.datetime({ offset: true }),
});

export const revokeExchangeRateSchema = z.strictObject({
  reason: z.string().trim().min(5).max(500),
});

export const updateCurrencySchema = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});

/**
 * Only the inputs. Rate, converted amount, fee and total are always computed by the server;
 * strict parsing rejects a request that tries to send them.
 */
export const createExchangeQuoteSchema = z.strictObject({
  businessId: z.uuid({ error: "Choose a business" }),
  sourceCurrency: codeSchema,
  targetCurrency: codeSchema,
  sourceAmount: decimalString("Enter the amount using digits only"),
});

export const exchangeQuoteListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type ManualExchangeRateInput = z.infer<typeof manualExchangeRateSchema>;
export type CreateExchangeQuoteInput = z.infer<typeof createExchangeQuoteSchema>;
