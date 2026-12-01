// Server-side egress guard for user-controlled URLs (scrape targets,
// webhook-family notifiers, SMTP hosts). Vendor endpoints are hardcoded and
// never pass through here.
//
// Denied: ranges that are never legitimate targets and always dangerous —
// link-local and cloud metadata, multicast, unspecified, broadcast. Loopback,
// RFC1918/ULA and public addresses stay allowed: self-hosted sidecars and
// in-cluster exporters live there (see e2e/78). Every redirect hop is
// re-validated and DNS resolves at send time. Rebinding between the check and
// the connect is not eliminated: pinning the IP would break TLS SNI.

import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const denied = new BlockList();
denied.addSubnet("0.0.0.0", 8, "ipv4");
denied.addSubnet("169.254.0.0", 16, "ipv4");
denied.addSubnet("224.0.0.0", 4, "ipv4");
denied.addAddress("255.255.255.255", "ipv4");
denied.addAddress("::", "ipv6");
denied.addSubnet("fe80::", 10, "ipv6");
denied.addSubnet("ff00::", 8, "ipv6");

// IPv4-mapped addresses (::ffff:a.b.c.d) are judged by their IPv4 part.
function isDeniedIP(ip: string): boolean {
  const family = isIP(ip);
  return family === 0 || denied.check(ip, family === 4 ? "ipv4" : "ipv6");
}

function stripBrackets(host: string): string {
  return host.replace(/^\[(.*)\]$/, "$1");
}

export async function assertSafeEgressHost(hostname: string): Promise<void> {
  const host = stripBrackets(hostname);
  let addresses: string[];
  try {
    addresses =
      isIP(host) !== 0
        ? [host]
        : (await dnsLookup(host, { all: true })).map(
            (record) => record.address,
          );
  } catch {
    throw new Error("egress denied: host could not be resolved");
  }
  if (addresses.length === 0 || addresses.some(isDeniedIP))
    throw new Error("egress denied: host resolves to a disallowed address");
}

export async function assertSafeEgressUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("egress denied: invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("egress denied: only http(s) URLs are allowed");
  await assertSafeEgressHost(url.hostname);
  return url;
}

export function isDisallowedLiteral(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return true;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  const host = stripBrackets(url.hostname);
  return isIP(host) !== 0 && isDeniedIP(host);
}

/**
 * fetch with the egress guard: every hop (initial and redirects) is validated.
 * Redirects are followed manually, up to `maxRedirects`; 301-303 turn a
 * non-GET request into a GET, as browsers do.
 */
export async function fetchEgress(
  input: string,
  init: RequestInit = {},
  maxRedirects = 5,
): Promise<Response> {
  let current = input;
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  for (let hop = 0; ; hop++) {
    const url = await assertSafeEgressUrl(current);
    const response = await fetch(url, {
      ...init,
      method,
      body,
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status))
      return response;
    await response.body?.cancel().catch(() => {});
    if (hop >= maxRedirects)
      throw new Error("egress denied: too many redirects");
    current = new URL(location, url).toString();
    if (
      [301, 302, 303].includes(response.status) &&
      method !== "GET" &&
      method !== "HEAD"
    ) {
      method = "GET";
      body = undefined;
    }
  }
}
