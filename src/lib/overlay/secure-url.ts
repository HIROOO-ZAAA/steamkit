function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;

  const octets = host.split(".");
  return (
    octets.length === 4 &&
    Number(octets[0]) === 127 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  );
}

/** Return a safe origin for token-bearing OBS URLs, upgrading public HTTP. */
export function secureOverlayOrigin(origin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") return parsed.origin;
  if (parsed.protocol !== "http:") return null;

  if (isLoopbackHostname(parsed.hostname)) return parsed.origin;
  if (parsed.port) return null;

  parsed.protocol = "https:";
  return parsed.origin;
}

/** Build a same-origin OBS URL and encode its bearer token as a query value. */
export function buildSecureOverlayUrl(
  origin: string,
  path: string,
  token: string,
): string | null {
  const safeOrigin = secureOverlayOrigin(origin);
  if (!safeOrigin || !token) return null;

  try {
    const base = new URL(safeOrigin);
    const target = new URL(path, base);
    if (target.origin !== base.origin) return null;
    target.searchParams.set("token", token);
    return target.toString();
  } catch {
    return null;
  }
}
