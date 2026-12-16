import type { Metadata } from "next";
import { ReviewQueue } from "@/features/businesses/review-queue";

export const metadata: Metadata = { title: "Verification reviews" };

export default function ReviewsPage() {
  return <ReviewQueue />;
}
