import type { UserAccountStatus } from "@suitrade/shared";
import { AppError } from "./errors";

export function assertAccountActive(status: UserAccountStatus): void {
  if (status === "ACTIVE") return;
  if (status === "SUSPENDED") {
    throw new AppError(403, "ACCOUNT_SUSPENDED", "This account is suspended");
  }
  throw new AppError(403, "ACCOUNT_DISABLED", "This account is disabled");
}
