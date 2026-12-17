import { isIP } from "node:net";

/**
 * Client address handling for requests the web server forwards to the API.
 *
 * Next.js only fills in `x-forwarded-for` when a request arrives without one, so a value the
 * browser sends reaches this server untouched. Forwarding it as-is lets any client choose the
 * address the API rate-limits by. Instead, the web server forwards exactly one address: the one
 * written by the outermost reverse proxy it trusts, counted from the right of the header, where
 * each proxy appends its peer. Everything to the left of that is client-controlled and dropped.
 *
 * `WEB_TRUSTED_PROXY_HOPS` is the number of reverse proxies in front of the web server that append
 * to `x-forwarded-for` (or overwrite it). 0 means none is trusted: no client address is forwarded
 * and the API sees the web server's own address, so rate limits are shared but cannot be dodged.
 */

export const MAX_TRUSTED_PROXY_HOPS = 5;

/** Headers a client could use to claim an address. None of them is passed to the API as received. */
export const CLIENT_ADDRESS_HEADERS = [
  "x-forwarded-for",
  "forwarded",
  "x-real-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "fastly-client-ip",
] as const;

export function trustedProxyHops(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_TRUSTED_PROXY_HOPS) return 0;
  return value;
}

/** Strips IPv6 brackets and a trailing port, then accepts the result only if it is an IP address. */
export function normaliseAddress(raw: string): string | null {
  let value = raw.trim();
  if (value.length === 0 || value.length > 64) return null;
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(value);
  if (bracketed?.[1]) value = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(value)) value = value.slice(0, value.lastIndexOf(":"));
  if (value.toLowerCase().startsWith("::ffff:") && isIP(value.slice(7)) === 4) value = value.slice(7);
  return isIP(value) === 0 ? null : value;
}

/**
 * The client address as seen by the outermost trusted proxy, or null when it cannot be known.
 * With fewer entries than trusted hops the chain is not what the configuration says, so no
 * address is claimed rather than one the client may have written.
 */
export function clientAddressFrom(forwardedFor: string | null, hops: number): string | null {
  if (hops < 1 || !forwardedFor) return null;
  const entries = forwardedFor
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length < hops) return null;
  const candidate = entries[entries.length - hops];
  return candidate ? normaliseAddress(candidate) : null;
}

const HOP_BY_HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "proxy-connection"]);
const DROPPED = new Set<string>([...HOP_BY_HOP, ...CLIENT_ADDRESS_HEADERS]);

/** Request headers for the API: the client's headers without hop-by-hop or address headers, plus one trusted address. */
export function upstreamRequestHeaders(incoming: Headers, hops: number): Headers {
  const headers = new Headers();
  incoming.forEach((value, key) => {
    if (!DROPPED.has(key.toLowerCase())) headers.set(key, value);
  });
  const client = clientAddressFrom(incoming.get("x-forwarded-for"), hops);
  if (client) headers.set("x-forwarded-for", client);
  return headers;
}
