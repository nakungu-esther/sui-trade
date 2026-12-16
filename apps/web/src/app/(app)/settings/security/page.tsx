import type { Metadata } from "next";
import { SecuritySettings } from "@/features/settings/security-settings";

export const metadata: Metadata = { title: "Security and privacy" };

export default function SecuritySettingsPage() {
  return <SecuritySettings />;
}
