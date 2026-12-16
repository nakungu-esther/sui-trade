import { emailNotificationTypes, type NotificationType } from "@suitrade/shared";
import { env } from "../../../config/env";

/**
 * Email copy is deliberately generic. It never includes amounts, wallet addresses, transaction digests,
 * buyer details, IP addresses, or bank data. The reader signs in to see details.
 * Only a short reference label (an invoice number or business name) is included.
 */
type EmailContext = {
  recipientName: string;
  label: string | null;
  link: string | null;
};

type Copy = { subject: string; lines: string[] };

const copy: Partial<Record<NotificationType, (label: string) => Copy>> = {
  "invoice.issued": (label) => ({
    subject: `Invoice ${label} issued`,
    lines: [`Invoice ${label} has been issued.`],
  }),
  "invoice.due_soon": (label) => ({
    subject: `Reminder: invoice ${label} is due soon`,
    lines: [`Invoice ${label} is approaching its due date and has not been paid in full.`],
  }),
  "invoice.overdue": (label) => ({
    subject: `Invoice ${label} is overdue`,
    lines: [`Invoice ${label} has passed its due date without full payment.`],
  }),
  "payment.received": (label) => ({
    subject: `Payment received for ${label}`,
    lines: [`A payment for ${label} has been received and verified.`],
  }),
  "payment.partially_received": (label) => ({
    subject: `Partial payment received for ${label}`,
    lines: [`A partial payment for ${label} has been received and verified. A balance remains.`],
  }),
  "settlement.completed": (label) => ({
    subject: "Settlement completed",
    lines: [`A settlement for ${label} has been confirmed as completed by the payout provider.`],
  }),
  "settlement.failed": (label) => ({
    subject: "Settlement failed",
    lines: [`A settlement for ${label} could not be completed. No action is taken automatically.`],
  }),
  "security.wallet_connected": (label) => ({
    subject: "Security alert: a wallet was added",
    lines: [`A new receiving wallet was added to ${label}.`, "If you did not expect this, review the business wallets now."],
  }),
  "security.wallet_verified": (label) => ({
    subject: "Security alert: wallet ownership verified",
    lines: [`Ownership of a receiving wallet for ${label} was verified.`, "If you did not expect this, review the business wallets now."],
  }),
  "security.new_sign_in": () => ({
    subject: "Security alert: new sign-in to your account",
    lines: [
      "Your SuiTrade Africa account was signed in to from a device or network we have not seen before.",
      "If this was not you, sign in, log out of other sessions, and contact support.",
    ],
  }),
  "security.ownership_transferred": (label) => ({
    subject: "Security alert: business ownership changed",
    lines: [`Ownership of ${label} was transferred.`, "If you did not expect this, contact support."],
  }),
  "security.role_changed": (label) => ({
    subject: "Security alert: your role changed",
    lines: [`Your role in ${label} was changed.`, "If you did not expect this, contact the business owner."],
  }),
  "security.password_changed": () => ({
    subject: "Security alert: your password was changed",
    lines: [
      "The password for your SuiTrade Africa account was just changed, and other sessions were signed out.",
      "If you did not do this, reset your password now and contact support.",
    ],
  }),
  "security.member_removed": (label) => ({
    subject: "You were removed from a business",
    lines: [`Your access to ${label} was removed.`, "If you did not expect this, contact the business owner."],
  }),
};

export type RenderedEmail = { subject: string; text: string; html: string };

export function renderEmail(type: NotificationType, context: EmailContext): RenderedEmail | null {
  if (!emailNotificationTypes.has(type)) return null;
  const build = copy[type];
  if (!build) return null;
  const label = context.label ?? "your business";
  const { subject, lines } = build(label);
  const url = `${env.appUrl}${context.link ?? "/notifications"}`;
  const greeting = `Hello ${context.recipientName},`;
  const footer = [
    "Sign in to SuiTrade Africa to see the details.",
    url,
    "",
    "You receive this email because of your notification preferences. Change them in Settings > Notifications.",
    "SuiTrade Africa will never ask for your password, private key, or seed phrase by email.",
  ];
  const text = [greeting, "", ...lines, "", ...footer].join("\n");
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p><a href="${escapeHtml(url)}">Sign in to see the details</a></p>`,
    `<p style="color:#666;font-size:12px">${escapeHtml(footer[3] ?? "")}<br>${escapeHtml(footer[4] ?? "")}</p>`,
  ].join("\n");
  return { subject, text, html };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Not a notification: sent only to the address that asked, with a single-use link. */
export function renderPasswordResetEmail(input: { recipientName: string; resetUrl: string; ttlMinutes: number }): RenderedEmail {
  const lines = [
    `Hello ${input.recipientName},`,
    "",
    "Someone asked to reset the password for your SuiTrade Africa account.",
    `Use this link within ${input.ttlMinutes} minutes. It works once.`,
    input.resetUrl,
    "",
    "If you did not ask for this, ignore this email. Your password stays the same.",
    "SuiTrade Africa will never ask for your password, private key, or seed phrase by email.",
  ];
  const html = [
    `<p>${escapeHtml(lines[0] ?? "")}</p>`,
    `<p>${escapeHtml(lines[2] ?? "")}<br>${escapeHtml(lines[3] ?? "")}</p>`,
    `<p><a href="${escapeHtml(input.resetUrl)}">Reset your password</a></p>`,
    `<p style="color:#666;font-size:12px">${escapeHtml(lines[6] ?? "")}<br>${escapeHtml(lines[7] ?? "")}</p>`,
  ].join("\n");
  return { subject: "Reset your SuiTrade Africa password", text: lines.join("\n"), html };
}

export function renderEmailVerificationEmail(input: { recipientName: string; verifyUrl: string; ttlHours: number }): RenderedEmail {
  const lines = [
    `Hello ${input.recipientName},`,
    "",
    "Confirm the email address for your SuiTrade Africa account.",
    `Use this link within ${input.ttlHours} hours. It works once.`,
    input.verifyUrl,
    "",
    "If you did not create an account, ignore this email.",
    "SuiTrade Africa will never ask for your password, private key, or seed phrase by email.",
  ];
  const html = [
    `<p>${escapeHtml(lines[0] ?? "")}</p>`,
    `<p>${escapeHtml(lines[2] ?? "")}<br>${escapeHtml(lines[3] ?? "")}</p>`,
    `<p><a href="${escapeHtml(input.verifyUrl)}">Confirm your email address</a></p>`,
    `<p style="color:#666;font-size:12px">${escapeHtml(lines[6] ?? "")}<br>${escapeHtml(lines[7] ?? "")}</p>`,
  ].join("\n");
  return { subject: "Confirm your SuiTrade Africa email address", text: lines.join("\n"), html };
}
