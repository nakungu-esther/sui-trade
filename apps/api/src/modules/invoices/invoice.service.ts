import { randomBytes } from "node:crypto";
import { Prisma } from "../../../generated/prisma/client";
import {
  InvalidTransitionError,
  assertTransition,
  formatMinorUnits,
  invoiceTransitions,
  quoteInvoice,
  roleHasPermission,
  type BusinessPermission,
} from "@suitrade/shared";
import type { InvoiceBody, InvoiceListQuery, UpdateInvoiceBody } from "@suitrade/validation";
import type { InvoiceRecord, PublicInvoice } from "@suitrade/types";
import { env } from "../../config/env";
import { requireCurrency } from "../../lib/currencies";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { merchantEvents } from "../developer/merchant-events";
import { notificationEvents } from "../notifications/events";

const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export const invoiceInclude = {
  business: { select: { businessName: true, country: true } },
  items: { orderBy: { position: "asc" as const } },
} satisfies Prisma.InvoiceInclude;

export type InvoiceWithItems = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function utcDate(value: string, endOfDay = false): Date {
  return new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
}

function toRecord(invoice: InvoiceWithItems, link?: { token: string }): InvoiceRecord {
  const decimals = invoice.currencyDecimals;
  return {
    id: invoice.id,
    businessId: invoice.businessId,
    businessName: invoice.business.businessName,
    invoiceNumber: invoice.invoiceNumber,
    buyerName: invoice.buyerName,
    buyerEmail: invoice.buyerEmail,
    buyerCompany: invoice.buyerCompany,
    buyerCountry: invoice.buyerCountry.trim(),
    buyerAddress: invoice.buyerAddress,
    issueDate: dateOnly(invoice.issueDate),
    dueDate: dateOnly(invoice.dueAt),
    currency: invoice.currency.trim(),
    subtotal: formatMinorUnits(invoice.subtotalMinor, decimals),
    tax: formatMinorUnits(invoice.taxMinor, decimals),
    discount: formatMinorUnits(invoice.discountMinor, decimals),
    totalAmount: formatMinorUnits(invoice.totalMinor, decimals),
    notes: invoice.notes,
    terms: invoice.paymentTerms,
    status: invoice.status,
    items: invoice.items.map((item) => ({
      id: item.id,
      description: item.description,
      quantity: item.quantity.toString(),
      unitPrice: formatMinorUnits(item.unitAmountMinor, decimals),
      lineTotal: formatMinorUnits(item.lineTotalMinor, decimals),
    })),
    createdAt: invoice.createdAt.toISOString(),
    updatedAt: invoice.updatedAt.toISOString(),
    ...(link
      ? { publicToken: link.token, publicUrl: `${env.appUrl}/invoices/public/${link.token}` }
      : {}),
  };
}

function toPublic(invoice: InvoiceWithItems): PublicInvoice {
  const record = toRecord(invoice);
  return {
    businessName: record.businessName,
    businessCountry: invoice.business.country.trim(),
    invoiceNumber: record.invoiceNumber,
    buyerName: record.buyerName,
    buyerCompany: record.buyerCompany,
    issueDate: record.issueDate,
    dueDate: record.dueDate,
    currency: record.currency,
    subtotal: record.subtotal,
    tax: record.tax,
    discount: record.discount,
    totalAmount: record.totalAmount,
    notes: record.notes,
    terms: record.terms,
    status: record.status,
    items: record.items.map(({ description, quantity, unitPrice, lineTotal }) => ({
      description,
      quantity,
      unitPrice,
      lineTotal,
    })),
    paymentEnabled: false,
  };
}

/**
 * Totals in the invoice's own currency, with decimal places from the currency registry. The currency
 * must be an enabled FIAT currency; a draft may keep a currency that was disabled after it was chosen.
 */
async function quote(input: UpdateInvoiceBody | InvoiceBody, currentCurrency?: string) {
  const keepsCurrent = currentCurrency !== undefined && currentCurrency.trim() === input.currency;
  const currency = await requireCurrency(input.currency, { type: "FIAT", allowDisabled: keepsCurrent });
  try {
    return quoteInvoice({
      currency: currency.code,
      decimals: currency.decimals,
      items: input.items,
      tax: input.tax,
      discount: input.discount,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invoice amounts are invalid";
    throw new AppError(422, "INVALID_AMOUNT", message);
  }
}

function itemData(quoted: Awaited<ReturnType<typeof quote>>) {
  return quoted.lines.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unitAmountMinor: line.unitAmountMinor,
    lineTotalMinor: line.lineTotalMinor,
    position: line.position,
  }));
}

async function requireInvoiceAccess(userId: string, businessId: string, permission: BusinessPermission) {
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId } },
  });
  if (!member || !roleHasPermission(member.role, permission)) {
    throw new AppError(404, "NOT_FOUND", "Invoice not found");
  }
}

export async function expireIfDue(invoice: InvoiceWithItems): Promise<InvoiceWithItems> {
  if (invoice.status !== "ISSUED" || invoice.dueAt >= new Date()) return invoice;
  assertTransition("invoice", invoiceTransitions, invoice.status, "EXPIRED");
  return prisma.invoice.update({
    where: { id: invoice.id },
    data: { status: "EXPIRED" },
    include: invoiceInclude,
  });
}

function newToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, publicTokenHash: sha256(token) };
}

/**
 * Who is acting: a signed-in member, or a merchant API key. An API key has no user, so the audit log
 * records the key's id and public prefix instead.
 */
export type InvoiceActor = { userId: string } | { userId: null; apiKeyId: string; keyPrefix: string };

function actorAudit(actor: InvoiceActor) {
  return actor.userId === null
    ? { actorUserId: null, via: { apiKeyId: actor.apiKeyId, keyPrefix: actor.keyPrefix } }
    : { actorUserId: actor.userId, via: {} };
}

export async function createInvoice(userId: string, input: InvoiceBody, meta: RequestMeta) {
  await requireInvoiceAccess(userId, input.businessId, "invoice:manage");
  return createInvoiceForBusiness(input.businessId, input, { userId }, meta);
}

/** The one place invoices are created. Callers check access first (membership or API key scope). */
export async function createInvoiceForBusiness(
  businessId: string,
  input: UpdateInvoiceBody,
  actor: InvoiceActor,
  meta: RequestMeta,
): Promise<InvoiceRecord> {
  const quoted = await quote(input);
  const { actorUserId, via } = actorAudit(actor);
  const link = newToken();
  try {
    const invoice = await prisma.$transaction(async (tx) => {
      const created = await tx.invoice.create({
        data: {
          businessId,
          invoiceNumber: input.invoiceNumber,
          buyerName: input.buyerName,
          buyerEmail: input.buyerEmail,
          buyerCompany: input.buyerCompany,
          buyerCountry: input.buyerCountry,
          buyerAddress: input.buyerAddress,
          issueDate: utcDate(input.issueDate),
          dueAt: utcDate(input.dueDate, true),
          currency: input.currency,
          currencyDecimals: quoted.decimals,
          subtotalMinor: quoted.subtotalMinor,
          taxMinor: quoted.taxMinor,
          discountMinor: quoted.discountMinor,
          totalMinor: quoted.totalMinor,
          notes: input.notes,
          paymentTerms: input.terms,
          status: "DRAFT",
          publicTokenHash: link.publicTokenHash,
          items: { create: itemData(quoted) },
        },
        include: invoiceInclude,
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "invoice.create",
          entityType: "invoice",
          entityId: created.id,
          businessId,
          metadata: { businessId, invoiceNumber: input.invoiceNumber, ...via },
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    merchantEvents.invoiceCreated(invoice.id);
    return toRecord(invoice, link);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "INVOICE_NUMBER_IN_USE", "This invoice number is already used by the business");
    }
    throw error;
  }
}

export async function listInvoices(userId: string, query: InvoiceListQuery) {
  const memberships = await prisma.businessMember.findMany({
    where: { userId },
    select: { businessId: true, role: true },
  });
  const allowed = memberships.filter((member) => roleHasPermission(member.role, "invoice:view")).map((member) => member.businessId);
  if (query.businessId && !allowed.includes(query.businessId)) {
    throw new AppError(404, "NOT_FOUND", "Invoice not found");
  }
  const businessIds = query.businessId ? [query.businessId] : allowed;
  const where: Prisma.InvoiceWhereInput = {
    businessId: { in: businessIds },
    ...(query.status ? { status: query.status } : {}),
    ...(query.q
      ? {
          OR: [
            { invoiceNumber: { contains: query.q, mode: "insensitive" } },
            { buyerName: { contains: query.q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const [total, rows] = await prisma.$transaction([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      include: invoiceInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);
  const invoices = [];
  for (const row of rows) invoices.push(toRecord(await expireIfDue(row)));
  return { invoices, page: query.page, limit: query.limit, total };
}

async function loadManaged(userId: string, invoiceId: string, permission: BusinessPermission) {
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: invoiceInclude });
  if (!invoice) throw new AppError(404, "NOT_FOUND", "Invoice not found");
  await requireInvoiceAccess(userId, invoice.businessId, permission);
  return expireIfDue(invoice);
}

export async function getInvoice(userId: string, invoiceId: string) {
  return toRecord(await loadManaged(userId, invoiceId, "invoice:view"));
}

export async function updateInvoice(userId: string, invoiceId: string, input: UpdateInvoiceBody, meta: RequestMeta) {
  const current = await loadManaged(userId, invoiceId, "invoice:manage");
  if (current.status !== "DRAFT") throw new AppError(409, "INVOICE_LOCKED", "Only a draft invoice can be edited");
  const quoted = await quote(input, current.currency);
  try {
    const invoice = await prisma.$transaction(async (tx) => {
      await tx.invoiceItem.deleteMany({ where: { invoiceId } });
      const updated = await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          invoiceNumber: input.invoiceNumber,
          buyerName: input.buyerName,
          buyerEmail: input.buyerEmail,
          buyerCompany: input.buyerCompany ?? null,
          buyerCountry: input.buyerCountry,
          buyerAddress: input.buyerAddress ?? null,
          issueDate: utcDate(input.issueDate),
          dueAt: utcDate(input.dueDate, true),
          currency: input.currency,
          currencyDecimals: quoted.decimals,
          subtotalMinor: quoted.subtotalMinor,
          taxMinor: quoted.taxMinor,
          discountMinor: quoted.discountMinor,
          totalMinor: quoted.totalMinor,
          notes: input.notes ?? null,
          paymentTerms: input.terms ?? null,
          items: { create: itemData(quoted) },
        },
        include: invoiceInclude,
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "invoice.update",
          entityType: "invoice",
          entityId: invoiceId,
          metadata: { businessId: current.businessId, invoiceNumber: input.invoiceNumber },
          ipAddress: meta.ipAddress,
        },
      });
      return updated;
    });
    return toRecord(invoice);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "INVOICE_NUMBER_IN_USE", "This invoice number is already used by the business");
    }
    throw error;
  }
}

async function changeStatus(
  userId: string,
  invoiceId: string,
  to: "ISSUED" | "CANCELLED",
  meta: RequestMeta,
) {
  const current = await loadManaged(userId, invoiceId, "invoice:manage");
  return applyStatusChange(current, to, { userId }, meta);
}

/** Issues an invoice for an API key. The caller has already scoped the invoice to the key's business. */
export async function issueInvoiceForBusiness(businessId: string, invoiceId: string, actor: InvoiceActor, meta: RequestMeta) {
  const found = await prisma.invoice.findFirst({ where: { id: invoiceId, businessId }, include: invoiceInclude });
  if (!found) throw new AppError(404, "NOT_FOUND", "Invoice not found");
  return applyStatusChange(await expireIfDue(found), "ISSUED", actor, meta);
}

async function applyStatusChange(current: InvoiceWithItems, to: "ISSUED" | "CANCELLED", actor: InvoiceActor, meta: RequestMeta) {
  const invoiceId = current.id;
  const { actorUserId, via } = actorAudit(actor);
  try {
    assertTransition("invoice", invoiceTransitions, current.status, to);
  } catch (error) {
    if (error instanceof InvalidTransitionError) {
      throw new AppError(409, "INVALID_TRANSITION", `An invoice cannot move from ${current.status} to ${to}`);
    }
    throw error;
  }
  const link = to === "ISSUED" ? newToken() : undefined;
  const invoice = await prisma.$transaction(async (tx) => {
    const updated = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        status: to,
        ...(to === "CANCELLED" ? { cancelledAt: new Date() } : {}),
        ...(link
          ? { publicTokenHash: link.publicTokenHash, publicTokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS) }
          : {}),
      },
      include: invoiceInclude,
    });
    await tx.auditLog.create({
      data: {
        actorUserId,
        action: to === "ISSUED" ? "invoice.issue" : "invoice.cancel",
        entityType: "invoice",
        entityId: invoiceId,
        businessId: current.businessId,
        metadata: { businessId: current.businessId, from: current.status, to, ...via },
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  // After commit, in the background. A notification problem never undoes the status change.
  if (to === "ISSUED") {
    notificationEvents.invoiceIssued(invoiceId);
    merchantEvents.invoiceIssued(invoiceId);
  } else notificationEvents.invoiceCancelled(invoiceId);
  return toRecord(invoice, link);
}

export function issueInvoice(userId: string, invoiceId: string, meta: RequestMeta) {
  return changeStatus(userId, invoiceId, "ISSUED", meta);
}

export function cancelInvoice(userId: string, invoiceId: string, meta: RequestMeta) {
  return changeStatus(userId, invoiceId, "CANCELLED", meta);
}

export async function rotatePublicLink(userId: string, invoiceId: string, meta: RequestMeta) {
  const current = await loadManaged(userId, invoiceId, "invoice:manage");
  if (current.status === "DRAFT" || current.status === "CANCELLED") {
    throw new AppError(409, "INVOICE_LOCKED", "A public link is available after the invoice is issued");
  }
  const link = newToken();
  const invoice = await prisma.$transaction(async (tx) => {
    const updated = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        publicTokenHash: link.publicTokenHash,
        publicTokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      },
      include: invoiceInclude,
    });
    await tx.auditLog.create({
      data: {
        actorUserId: userId,
        action: "invoice.public_link_rotated",
        entityType: "invoice",
        entityId: invoiceId,
        metadata: { businessId: current.businessId },
        ipAddress: meta.ipAddress,
      },
    });
    return updated;
  });
  return toRecord(invoice, link);
}

export async function getPublicInvoice(token: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { publicTokenHash: sha256(token) },
    include: invoiceInclude,
  });
  if (!invoice || invoice.status === "DRAFT") throw new AppError(404, "NOT_FOUND", "Invoice not found");
  if (!invoice.publicTokenExpiresAt || invoice.publicTokenExpiresAt <= new Date()) {
    throw new AppError(410, "TOKEN_EXPIRED", "This invoice link has expired");
  }
  return toPublic(await expireIfDue(invoice));
}
