import type { NextFunction, Request, Response } from "express";
import { roleHasPermission, type BusinessPermission, type BusinessRole, type PlatformRole } from "@suitrade/shared";
import { z } from "zod";
import { AppError } from "../lib/errors";
import { prisma } from "../lib/prisma";

async function loadBusinessMembership(req: Request): Promise<BusinessRole> {
  if (!req.user) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  }
  const raw = req.params.businessId;
  const businessId = Array.isArray(raw) ? raw[0] : raw;
  if (!businessId || !z.uuid().safeParse(businessId).success) {
    throw new AppError(400, "INVALID_BUSINESS", "A valid business id is required");
  }
  const member = await prisma.businessMember.findUnique({
    where: { businessId_userId: { businessId, userId: req.user.id } },
  });
  if (!member) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
  }
  req.businessId = businessId;
  req.businessRole = member.role;
  return member.role;
}

export function requirePlatformRole(...roles: PlatformRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      next(new AppError(401, "UNAUTHENTICATED", "Authentication required"));
      return;
    }
    if (!roles.includes(req.user.platformRole)) {
      next(new AppError(403, "FORBIDDEN", "You do not have access to this resource"));
      return;
    }
    next();
  };
}

export function requireBusinessRole(...roles: BusinessRole[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const role = await loadBusinessMembership(req);
      if (!roles.includes(role)) {
        throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireBusinessPermission(permission: BusinessPermission) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const role = await loadBusinessMembership(req);
      if (!roleHasPermission(role, permission)) {
        throw new AppError(403, "FORBIDDEN", "You do not have access to this business action");
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
