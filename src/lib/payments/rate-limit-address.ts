import { isIP } from "node:net";

/**
 * Read only the address set by the trusted Nginx proxy. The proxy overwrites
 * this header from its socket peer address; caller-supplied X-Forwarded-For
 * values are intentionally ignored.
 */
export function getTrustedRateLimitAddress(headers: Headers): string {
  const address = headers.get("x-real-ip")?.trim() ?? "";
  return isIP(address) ? address : "unknown";
}
