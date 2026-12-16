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
      /** Set by authenticateApiKey on /api/v1 routes. Never set together with user. */
      apiKey?: {
        id: string;
        businessId: string;
        prefix: string;
        environment: "TEST" | "LIVE";
        permissions: string[];
      };
    }
  }
}

export {};
