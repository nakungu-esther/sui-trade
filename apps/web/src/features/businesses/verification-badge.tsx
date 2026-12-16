import { businessVerificationLabels } from "@suitrade/shared";
import type { BusinessVerificationState } from "@suitrade/types";
import { Badge } from "@/components/ui/badge";

const tones: Record<BusinessVerificationState, "neutral" | "success" | "warning" | "danger"> = {
  NOT_STARTED: "neutral",
  IN_PROGRESS: "neutral",
  SUBMITTED: "warning",
  UNDER_REVIEW: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  REQUIRES_MORE_INFORMATION: "warning",
};

export function VerificationBadge({ status }: { status: BusinessVerificationState }) {
  return <Badge tone={tones[status]}>{businessVerificationLabels[status]}</Badge>;
}
