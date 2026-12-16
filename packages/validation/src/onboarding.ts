import {
  documentCategories,
  expectedMonthlyVolumes,
  FULL_OWNERSHIP_BASIS_POINTS,
  ownerRoles,
} from "@suitrade/shared";
import { z } from "zod";
import { emailSchema } from "./auth";
import { countrySchema } from "./business";

const text = (min: number, max: number, message: string) => z.string().trim().min(min, { error: message }).max(max);

/** Empty strings clear an optional field; undefined leaves it unchanged. */
const clearableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value ? value : null));

const clearableWebsite = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .optional()
  .transform((value, context) => {
    if (value === undefined) return undefined;
    if (!value) return null;
    const parsed = z.url({ protocol: /^https?$/, error: "Enter a valid website URL" }).safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: "Enter a valid website URL" });
      return z.NEVER;
    }
    return parsed.data;
  });

export const businessIdSchema = z.uuid({ error: "Choose a business" });

export const onboardingBusinessQuerySchema = z.object({ businessId: businessIdSchema });

export const onboardingProfileSchema = z
  .strictObject({
    businessId: businessIdSchema,
    businessName: text(2, 160, "Enter the business name").optional(),
    legalName: text(2, 200, "Enter the registered legal name").optional(),
    tradingName: clearableText(160),
    registrationNumber: clearableText(64),
    businessType: text(2, 80, "Enter the business type").optional(),
    industry: clearableText(120),
    country: countrySchema.optional(),
    operatingCountries: z
      .array(countrySchema)
      .max(30)
      .optional()
      .transform((value) => (value ? [...new Set(value)] : undefined)),
    businessAddress: clearableText(240),
    city: clearableText(120),
    contactEmail: emailSchema.optional(),
    contactPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{7,32}$/, { error: "Enter a phone number with country code" })
      .optional(),
    website: clearableWebsite,
    description: clearableText(1000),
    expectedMonthlyVolume: z.enum(expectedMonthlyVolumes).nullable().optional(),
    mainActivities: clearableText(1000),
  })
  .refine((value) => Object.entries(value).some(([key, field]) => key !== "businessId" && field !== undefined), {
    error: "Provide a field to update",
  });

export const onboardingDocumentSchema = z.strictObject({
  businessId: businessIdSchema,
  category: z.enum(documentCategories),
  fileName: z.string().trim().min(1).max(180),
  contentType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
});

const ownerFields = {
  fullName: text(2, 160, "Enter the person's full name"),
  roles: z
    .array(z.enum(ownerRoles))
    .min(1, { error: "Choose at least one role" })
    .max(ownerRoles.length)
    .transform((value) => [...new Set(value)]),
  ownershipBasisPoints: z
    .number()
    .int({ error: "Use whole basis points (100 = 1 %)" })
    .min(1)
    .max(FULL_OWNERSHIP_BASIS_POINTS)
    .nullable()
    .optional(),
  countryOfResidence: countrySchema.nullable().optional(),
  isBeneficialOwner: z.boolean().optional(),
};

export const businessOwnerSchema = z.strictObject({ businessId: businessIdSchema, ...ownerFields });

export const updateBusinessOwnerSchema = z
  .strictObject({
    businessId: businessIdSchema,
    fullName: ownerFields.fullName.optional(),
    roles: ownerFields.roles.optional(),
    ownershipBasisPoints: ownerFields.ownershipBasisPoints,
    countryOfResidence: ownerFields.countryOfResidence,
    isBeneficialOwner: ownerFields.isBeneficialOwner,
  })
  .refine((value) => Object.entries(value).some(([key, field]) => key !== "businessId" && field !== undefined), {
    error: "Provide a field to update",
  });

export const onboardingSubmitSchema = z.strictObject({
  businessId: businessIdSchema,
  /** The merchant confirms the information is accurate. It is not a compliance attestation by SuiTrade Africa. */
  confirmAccuracy: z.literal(true, { error: "Confirm that the information is accurate" }),
});

export const requestMoreInformationSchema = z.strictObject({
  message: text(5, 1000, "Explain what the business needs to provide"),
});

export const emailVerificationSchema = z.strictObject({
  token: z.string().trim().min(20).max(200),
});

export type OnboardingProfileInput = z.infer<typeof onboardingProfileSchema>;
export type OnboardingDocumentInput = z.infer<typeof onboardingDocumentSchema>;
export type BusinessOwnerInput = z.infer<typeof businessOwnerSchema>;
export type UpdateBusinessOwnerInput = z.infer<typeof updateBusinessOwnerSchema>;
