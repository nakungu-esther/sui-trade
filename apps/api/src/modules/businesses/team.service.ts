import { randomBytes } from "node:crypto";
import type { BusinessRole } from "@suitrade/shared";
import type { InviteMemberInput, UpdateMemberInput } from "@suitrade/validation";
import { env } from "../../config/env";
import { AppError, isUniqueViolation } from "../../lib/errors";
import type { RequestMeta } from "../../lib/http";
import { prisma } from "../../lib/prisma";
import { sha256 } from "../../lib/tokens";
import { toInvitationProfile, toMemberProfile } from "./business.presenter";
import { notificationEvents } from "../notifications/events";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function assertCanAssign(actorRole: BusinessRole, nextRole: "ADMINISTRATOR" | "FINANCE_OFFICER", targetRole: BusinessRole) {
  if (targetRole === "OWNER") {
    throw new AppError(403, "FORBIDDEN", "Transfer ownership before changing the owner's role");
  }
  if (actorRole === "ADMINISTRATOR" && (targetRole !== "FINANCE_OFFICER" || nextRole !== "FINANCE_OFFICER")) {
    throw new AppError(403, "FORBIDDEN", "Administrators can change finance officers only");
  }
  if (actorRole !== "OWNER" && actorRole !== "ADMINISTRATOR") {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
  }
}

export async function listMembers(businessId: string) {
  const members = await prisma.businessMember.findMany({
    where: { businessId },
    include: { user: { select: { fullName: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });
  return members.map(toMemberProfile);
}

export async function listInvitations(businessId: string) {
  const invitations = await prisma.businessInvitation.findMany({
    where: { businessId },
    orderBy: { createdAt: "desc" },
  });
  return invitations.map(toInvitationProfile);
}

export async function inviteMember(
  businessId: string,
  actor: { id: string; role: BusinessRole },
  input: InviteMemberInput,
  meta: RequestMeta,
) {
  if (actor.role === "ADMINISTRATOR" && input.role !== "FINANCE_OFFICER") {
    throw new AppError(403, "FORBIDDEN", "Administrators can invite finance officers only");
  }
  if (actor.role !== "OWNER" && actor.role !== "ADMINISTRATOR") {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
  }

  const actorUser = await prisma.user.findUnique({ where: { id: actor.id }, select: { email: true } });
  if (!actorUser) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  if (actorUser.email === input.email) {
    throw new AppError(422, "CANNOT_INVITE_SELF", "You cannot invite your own email address");
  }

  const existingUser = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
  if (existingUser) {
    const membership = await prisma.businessMember.findUnique({
      where: { businessId_userId: { businessId, userId: existingUser.id } },
      select: { id: true },
    });
    if (membership) throw new AppError(409, "ALREADY_MEMBER", "That person is already on this business");
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  try {
    const invitation = await prisma.$transaction(async (tx) => {
      const pending = await tx.businessInvitation.findFirst({
        where: { businessId, pendingEmail: input.email },
      });
      if (pending && pending.expiresAt > new Date()) {
        throw new AppError(409, "INVITATION_EXISTS", "An active invitation already exists for this email");
      }
      const saved = pending
        ? await tx.businessInvitation.update({
            where: { id: pending.id },
            data: {
              role: input.role,
              tokenHash: sha256(token),
              expiresAt,
              invitedByUserId: actor.id,
              pendingEmail: input.email,
            },
          })
        : await tx.businessInvitation.create({
            data: {
              businessId,
              email: input.email,
              pendingEmail: input.email,
              role: input.role,
              tokenHash: sha256(token),
              expiresAt,
              invitedByUserId: actor.id,
            },
          });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: "invitation.create",
          entityType: "business_invitation",
          entityId: saved.id,
          metadata: { businessId, email: input.email, role: input.role },
          ipAddress: meta.ipAddress,
        },
      });
      return saved;
    });
    return {
      invitation: toInvitationProfile(invitation),
      token,
      acceptUrl: `${env.appUrl}/invitations/accept?token=${encodeURIComponent(token)}`,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isUniqueViolation(error)) {
      throw new AppError(409, "INVITATION_EXISTS", "An active invitation already exists for this email");
    }
    throw error;
  }
}

async function invitationForToken(token: string, userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  const invitation = await prisma.businessInvitation.findUnique({ where: { tokenHash: sha256(token) } });
  if (!invitation || invitation.email !== user.email || invitation.acceptedAt || invitation.declinedAt) {
    throw new AppError(400, "INVITATION_INVALID", "This invitation is not valid");
  }
  if (invitation.expiresAt <= new Date()) {
    throw new AppError(400, "INVITATION_EXPIRED", "This invitation has expired");
  }
  return { invitation, email: user.email };
}

export async function acceptInvitation(userId: string, token: string, meta: RequestMeta) {
  const { invitation } = await invitationForToken(token, userId);
  try {
    const member = await prisma.$transaction(async (tx) => {
      const existing = await tx.businessMember.findUnique({
        where: { businessId_userId: { businessId: invitation.businessId, userId } },
      });
      if (existing) throw new AppError(409, "ALREADY_MEMBER", "You are already on this business");
      const created = await tx.businessMember.create({
        data: { businessId: invitation.businessId, userId, role: invitation.role },
        include: { user: { select: { fullName: true, email: true } } },
      });
      await tx.businessInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date(), pendingEmail: null },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: userId,
          action: "invitation.accept",
          entityType: "business_invitation",
          entityId: invitation.id,
          metadata: { businessId: invitation.businessId, role: invitation.role },
          ipAddress: meta.ipAddress,
        },
      });
      return created;
    });
    return { businessId: invitation.businessId, member: toMemberProfile(member) };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isUniqueViolation(error)) throw new AppError(409, "ALREADY_MEMBER", "You are already on this business");
    throw error;
  }
}

export async function declineInvitation(userId: string, token: string, meta: RequestMeta) {
  const { invitation } = await invitationForToken(token, userId);
  await prisma.$transaction(async (tx) => {
    await tx.businessInvitation.update({
      where: { id: invitation.id },
      data: { declinedAt: new Date(), pendingEmail: null },
    });
    await tx.auditLog.create({
      data: {
        actorUserId: userId,
        action: "invitation.decline",
        entityType: "business_invitation",
        entityId: invitation.id,
        metadata: { businessId: invitation.businessId },
        ipAddress: meta.ipAddress,
      },
    });
  });
}

export async function updateMemberRole(
  businessId: string,
  memberId: string,
  actor: { id: string; role: BusinessRole },
  input: UpdateMemberInput,
  meta: RequestMeta,
) {
  const member = await prisma.businessMember.findFirst({ where: { id: memberId, businessId } });
  if (!member) throw new AppError(404, "NOT_FOUND", "Team member not found");
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { ownerId: true } });
  if (!business) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
  if (member.userId === business.ownerId) {
    throw new AppError(409, "OWNER_REQUIRED", "Transfer ownership before changing the owner's role");
  }
  assertCanAssign(actor.role, input.role, member.role);
  const owners = await prisma.businessMember.count({ where: { businessId, role: "OWNER" } });
  if (member.role === "OWNER" && owners <= 1) {
    throw new AppError(409, "OWNER_REQUIRED", "A business must keep at least one owner");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.businessMember.update({
      where: { id: member.id },
      data: { role: input.role },
      include: { user: { select: { fullName: true, email: true } } },
    });
    const audit = await tx.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: "member.role_changed",
        entityType: "business_member",
        entityId: member.id,
        metadata: { businessId, from: member.role, to: input.role },
        ipAddress: meta.ipAddress,
      },
    });
    return { saved, auditId: audit.id };
  });
  notificationEvents.memberRoleChanged({
    businessId,
    userId: member.userId,
    fromRole: member.role,
    toRole: input.role,
    eventId: updated.auditId,
  });
  return toMemberProfile(updated.saved);
}

export async function removeMember(
  businessId: string,
  memberId: string,
  actor: { id: string; role: BusinessRole },
  meta: RequestMeta,
) {
  const member = await prisma.businessMember.findFirst({ where: { id: memberId, businessId } });
  if (!member) throw new AppError(404, "NOT_FOUND", "Team member not found");
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { ownerId: true } });
  if (!business) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
  if (member.userId === business.ownerId || member.role === "OWNER") {
    const owners = await prisma.businessMember.count({ where: { businessId, role: "OWNER" } });
    if (member.userId === business.ownerId || owners <= 1) {
      throw new AppError(409, "OWNER_REQUIRED", "A business must keep its owner");
    }
  }
  if (actor.role === "ADMINISTRATOR" && member.role !== "FINANCE_OFFICER") {
    throw new AppError(403, "FORBIDDEN", "Administrators can remove finance officers only");
  }
  if (actor.role !== "OWNER" && actor.role !== "ADMINISTRATOR") {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
  }
  const auditId = await prisma.$transaction(async (tx) => {
    await tx.businessMember.delete({ where: { id: member.id } });
    const audit = await tx.auditLog.create({
      data: {
        actorUserId: actor.id,
        action: "member.removed",
        entityType: "business_member",
        entityId: member.id,
        metadata: { businessId, userId: member.userId, role: member.role },
        ipAddress: meta.ipAddress,
      },
    });
    return audit.id;
  });
  notificationEvents.memberRemoved({ businessId, userId: member.userId, eventId: auditId });
}

export async function transferOwnership(
  businessId: string,
  actorUserId: string,
  memberId: string,
  meta: RequestMeta,
) {
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { ownerId: true } });
  if (!business) throw new AppError(403, "FORBIDDEN", "You do not have access to this business");
  if (business.ownerId !== actorUserId) {
    throw new AppError(403, "FORBIDDEN", "Only the current owner can transfer ownership");
  }
  const target = await prisma.businessMember.findFirst({ where: { id: memberId, businessId } });
  if (!target) throw new AppError(404, "NOT_FOUND", "Team member not found");
  if (target.userId === actorUserId) {
    throw new AppError(422, "ALREADY_OWNER", "You already own this business");
  }
  const auditId = await prisma.$transaction(async (tx) => {
    await tx.business.update({ where: { id: businessId }, data: { ownerId: target.userId } });
    await tx.businessMember.update({ where: { id: target.id }, data: { role: "OWNER" } });
    await tx.businessMember.updateMany({
      where: { businessId, userId: actorUserId },
      data: { role: "ADMINISTRATOR" },
    });
    const audit = await tx.auditLog.create({
      data: {
        actorUserId,
        action: "business.ownership_transferred",
        entityType: "business",
        entityId: businessId,
        metadata: { fromUserId: actorUserId, toUserId: target.userId },
        ipAddress: meta.ipAddress,
      },
    });
    return audit.id;
  });
  notificationEvents.ownershipTransferred({ businessId, fromUserId: actorUserId, toUserId: target.userId, eventId: auditId });
}
