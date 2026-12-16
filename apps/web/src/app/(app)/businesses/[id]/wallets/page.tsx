import type { Metadata } from "next";
import { WalletView } from "@/features/businesses/wallet-view";

export const metadata: Metadata = { title: "Wallets" };

export default async function WalletsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WalletView businessId={id} />;
}
