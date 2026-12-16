import type { Metadata } from "next";
import { TeamIndex } from "@/features/businesses/team-index";

export const metadata: Metadata = { title: "Team" };

export default function TeamPage() {
  return <TeamIndex />;
}
