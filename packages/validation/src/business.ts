import { z } from "zod";
import { emailSchema } from "./auth";

const requiredText = (min: number, max: number, message: string) =>
  z.string().trim().min(min, { error: message }).max(max);

export const countrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, { error: "Use a two-letter country code" });

function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : undefined));
}

function optionalRegistrationNumber() {
  return z
    .string()
    .trim()
    .max(64)
    .nullable()
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null || value.length === 0) return null;
      return value;
    });
}

const websiteSchema = z
  .string()
  .trim()
  .max(300)
  .optional()
  .transform((value, context) => {
    if (!value) return undefined;
    const parsed = z.url({ error: "Enter a valid website URL" }).safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: "Enter a valid website URL" });
      return z.NEVER;
    }
    return parsed.data;
  });

export const createBusinessSchema = z.strictObject({
  businessName: requiredText(2, 160, "Enter the business name"),
  registrationNumber: optionalRegistrationNumber(),
  businessType: requiredText(2, 80, "Enter the business type"),
  country: countrySchema,
  businessAddress: requiredText(5, 240, "Enter the business address"),
  contactEmail: emailSchema,
  contactPhone: requiredText(7, 32, "Enter a contact phone number"),
  website: websiteSchema,
  description: optionalText(1000),
});

export const updateBusinessSchema = createBusinessSchema
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    error: "Provide a field to update",
  });

export const inviteMemberSchema = z.strictObject({
  email: emailSchema,
  role: z.enum(["ADMINISTRATOR", "FINANCE_OFFICER"]),
});

export const invitationTokenSchema = z.strictObject({
  token: z.string().trim().min(20).max(200),
});

export const updateMemberSchema = z.strictObject({
  role: z.enum(["ADMINISTRATOR", "FINANCE_OFFICER"]),
});

export const transferOwnershipSchema = z.strictObject({
  memberId: z.uuid({ error: "Choose a team member" }),
});

export const rejectVerificationSchema = z.strictObject({
  reason: requiredText(5, 500, "Enter the reason for rejection"),
});

export const walletNetworkSchema = z.enum(["testnet", "mainnet"]);

export const createWalletSchema = z.strictObject({
  walletAddress: z.string().trim().min(3).max(100),
  network: walletNetworkSchema,
  label: optionalText(80),
});

export const verifyWalletSchema = z.strictObject({
  nonce: z.string().trim().min(20).max(200),
  signature: z.string().trim().min(20).max(2000),
});

export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;
export type CreateWalletInput = z.infer<typeof createWalletSchema>;
export type VerifyWalletInput = z.infer<typeof verifyWalletSchema>;
