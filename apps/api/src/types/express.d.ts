import type { BusinessRole } from "@suitrade/shared";
import type { PublicUser } from "@suitrade/types";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      user?: PublicUser;
      sessionId?: string;
      businessId?: string;
      businessRole?: BusinessRole;
    }
  }
}

export {};
