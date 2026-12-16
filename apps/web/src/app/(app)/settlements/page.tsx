import type { Metadata } from "next";
import { EmptyModule } from "@/components/shell/empty-module";

export const metadata: Metadata = { title: "Settlements" };

export default function SettlementsPage() {
  return (
    <EmptyModule
      eyebrow="Phase 4"
      title="Settlements"
      description="No licensed payout partner is connected. A later sandbox adapter will label every quote and payout as simulated. An on-chain payment will not be treated as a completed local-currency payout."
    />
  );
}
