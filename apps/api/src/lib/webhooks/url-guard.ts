import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { env } from "../../config/env";

/**
 * Server-side request forgery protection for merchant webhook URLs.
 *
 * A URL is checked when it is registered and again on every delivery. The delivery request uses
 * `guardedLookup` as its DNS resolver, so the address that is checked is the address that is
 * connected to: a name that resolves to a public address at registration and to 127.0.0.1 later
 * (DNS rebinding) is refused at delivery time. Redirects are never followed.
 */

export class BlockedTargetError extends Error {
  readonly code = "WEBHOOK_TARGET_BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "BlockedTargetError";
  }
}

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata at 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, including broadcast
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 32], // Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

const BLOCKED_NAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.localdomain$/i, /^metadata$/i, /^metadata\.google\.internal$/i];

function allowPrivate(): boolean {
  return env.webhooks.allowPrivateTargets;
}

/** True when the address is loopback, private, link-local, reserved or otherwise not on the public internet. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    // IPv4-mapped addresses (::ffff:a.b.c.d, also written in hex) are refused outright. They are not
    // in the BlockList, because Node also applies a ::ffff:0:0/96 rule to every plain IPv4 address.
    if (/^(0{0,4}:){0,5}:?ffff:/i.test(address) || /^::ffff:/i.test(address)) return true;
    return blocked.check(address, "ipv6");
  }
  return true;
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** Static checks, without DNS. Throws BlockedTargetError with a message safe to show the merchant. */
export function assertAllowedWebhookUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedTargetError("Enter a full URL, such as https://example.com/webhooks");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BlockedTargetError("Webhook URLs must use https");
  }
  if (url.protocol === "http:" && env.webhooks.requireHttps) {
    throw new BlockedTargetError("Webhook URLs must use https");
  }
  if (url.username || url.password) {
    throw new BlockedTargetError("Webhook URLs cannot contain a user name or password");
  }
  if (url.hash) {
    throw new BlockedTargetError("Webhook URLs cannot contain a fragment");
  }
  const host = stripBrackets(url.hostname);
  if (!host) throw new BlockedTargetError("Webhook URLs need a host name");
  if (allowPrivate()) return url;
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new BlockedTargetError("Webhook URLs cannot point to private, loopback or reserved addresses");
    return url;
  }
  if (!host.includes(".") || BLOCKED_NAMES.some((pattern) => pattern.test(host))) {
    throw new BlockedTargetError("Webhook URLs must use a public host name");
  }
  return url;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * DNS resolver for delivery requests. Resolves every address for the name and refuses the request
 * if any of them is blocked, so a name cannot mix a public and a private address.
 */
export function guardedLookup(hostname: string, options: { all?: boolean; family?: number } | number, callback: LookupCallback): void {
  const wantsAll = typeof options === "object" && options.all === true;
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) {
      callback(error, wantsAll ? [] : "", 0);
      return;
    }
    const list = addresses as LookupAddress[];
    if (list.length === 0) {
      callback(Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" }), wantsAll ? [] : "", 0);
      return;
    }
    if (!allowPrivate() && list.some((entry) => isBlockedAddress(entry.address))) {
      callback(new BlockedTargetError("The webhook host resolves to a private, loopback or reserved address"), wantsAll ? [] : "", 0);
      return;
    }
    if (wantsAll) callback(null, list);
    else callback(null, list[0]!.address, list[0]!.family);
  });
}

/** Registration-time DNS check, so an obviously internal name is refused before it is saved. */
export function resolveAndCheck(url: URL): Promise<void> {
  const host = stripBrackets(url.hostname);
  if (allowPrivate() || isIP(host)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    guardedLookup(host, { all: true }, (error) => {
      if (error instanceof BlockedTargetError) reject(error);
      else if (error) reject(new BlockedTargetError("The webhook host name could not be resolved"));
      else resolve();
    });
  });
}
