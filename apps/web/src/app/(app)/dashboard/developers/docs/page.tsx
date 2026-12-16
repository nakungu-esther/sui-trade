import type { Metadata } from "next";
import { ApiDocs } from "@/features/developers/docs";

export const metadata: Metadata = { title: "API reference" };

export default function ApiDocsPage() {
  return <ApiDocs />;
}
