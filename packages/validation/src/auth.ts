import { z } from "zod";

export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email({ error: "Enter a valid email address" }));

export const passwordSchema = z
  .string()
  .min(12, { error: "Use at least 12 characters" })
  .max(128, { error: "Use at most 128 characters" })
  .regex(/[A-Za-z]/, { error: "Include at least one letter" })
  .regex(/[0-9]/, { error: "Include at least one number" });

export const registerSchema = z.strictObject({
  fullName: z
    .string()
    .trim()
    .min(2, { error: "Enter the account holder's name" })
    .max(120)
    .refine((value) => {
      for (const character of value) {
        const code = character.codePointAt(0) ?? 0;
        if (code <= 31 || code === 127) return false;
      }
      return true;
    }, {
      error: "Name contains invalid characters",
    }),
  email: emailSchema,
  password: passwordSchema,
});

export const registerFormSchema = registerSchema
  .extend({
    confirmPassword: z.string().min(1, { error: "Confirm your password" }),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    error: "Passwords do not match",
  });

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, { error: "Enter your password" }).max(128),
});

export const passwordResetRequestSchema = z.strictObject({
  email: emailSchema,
});

export const passwordResetConfirmSchema = z.strictObject({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, { error: "This reset link is not valid" }),
  password: passwordSchema,
});

export const passwordResetFormSchema = z
  .strictObject({
    password: passwordSchema,
    confirmPassword: z.string().min(1, { error: "Confirm your password" }),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    error: "Passwords do not match",
  });

export const changePasswordSchema = z
  .strictObject({
    currentPassword: z.string().min(1, { error: "Enter your current password" }).max(128),
    newPassword: passwordSchema,
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    path: ["newPassword"],
    error: "Choose a password you are not using now",
  });

export const deactivateAccountSchema = z.strictObject({
  password: z.string().min(1, { error: "Enter your password" }).max(128),
  confirm: z.literal("DEACTIVATE", { error: "Type DEACTIVATE to confirm" }),
});

export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;
export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type DeactivateAccountInput = z.infer<typeof deactivateAccountSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type RegisterFormInput = z.infer<typeof registerFormSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
