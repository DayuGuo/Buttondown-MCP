const EXACT_REDIRECTS = new Set([
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://claude.ai/api/mcp/auth_callback",
  "https://www.cursor.com/agents/mcp/oauth/callback",
]);

const CHATGPT_CALLBACK_ID = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/;
const LOOPBACK_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

// Single-owner allowlist. HTTPS callbacks are the documented client URLs.
// Loopback follows RFC 8252: any port, host and path still have to match.
export function isAllowedRedirectUri(value: string): boolean {
  if (EXACT_REDIRECTS.has(value) || CHATGPT_CALLBACK_ID.test(value)) return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || url.username || url.password || url.search || url.hash) return false;
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return false;
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  const parts = url.pathname.split("/");
  const pathOk = (parts.length === 2 && parts[1] === "callback")
    || (parts.length === 3 && parts[1] === "callback" && LOOPBACK_SEGMENT.test(parts[2]));
  return pathOk && url.href === value;
}
