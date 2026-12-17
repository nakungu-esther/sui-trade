import type { NextRequest } from "next/server";
import { trustedProxyHops, upstreamRequestHeaders } from "@/lib/forwarded";

export const dynamic = "force-dynamic";

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const apiUrl = process.env.API_URL ?? "http://localhost:4000";
  const destination = new URL(`/api/${path.join("/")}`, apiUrl);
  destination.search = request.nextUrl.search;

  // Client-supplied address headers are never passed on: see lib/forwarded.ts.
  const headers = upstreamRequestHeaders(request.headers, trustedProxyHops(process.env.WEB_TRUSTED_PROXY_HOPS));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const upstream = await fetch(destination, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
    cache: "no-store",
  });

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "set-cookie" || lower === "content-encoding" || lower === "content-length") return;
    responseHeaders.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) {
    responseHeaders.append("set-cookie", cookie);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
