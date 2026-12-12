import OAuthProvider, {
  AuthorizationError,
  OAuthError,
  authorizationErrorRedirect,
  insufficientScope,
  type OAuthHelpers,
  type OAuthResourceAuth,
} from "@cloudflare/workers-oauth-provider";
import { isAllowedRedirectUri } from "./redirects.ts";

export interface OAuthEnv {
  OAUTH_KV: KVNamespace;
  OWNER_CODE?: string;
}

interface OwnerGrant {
  owner: true;
  codeHash: string;
}

export const OWNER_SCOPE = "buttondown";
const OWNER_ID = "owner";
const OWNER_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const AUTHORIZE_PATH = "/authorize";
const MCP_PATH = "/mcp";
const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";
const REFRESH_IDLE_SECONDS = 30 * 24 * 60 * 60;
const ENCODER = new TextEncoder();

type AuthEnv = OAuthEnv & { OAUTH_PROVIDER: OAuthHelpers };
type McpHandler<Env> = Pick<Required<ExportedHandler<Env>>, "fetch">;

export function isOwnerCodeConfigured(value: unknown): value is string {
  return typeof value === "string" && OWNER_CODE_PATTERN.test(value);
}

// The access token is a second secret so the OAuth connection code is not also a bearer credential.
export function isAccessTokenConfigured(token: unknown, ownerCode: unknown): token is string {
  if (!isOwnerCodeConfigured(token)) return false;
  return !(typeof ownerCode === "string" && sameSecret(ownerCode, token));
}

export function requestHasAccessToken(token: unknown, ownerCode: unknown, authorization: string | null): boolean {
  if (!isAccessTokenConfigured(token, ownerCode) || !authorization) return false;
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization.trim());
  return match !== null && sameSecret(token, match[1]);
}

function sameSecret(expected: string, submitted: string): boolean {
  if (expected.length !== submitted.length) return false;
  return crypto.subtle.timingSafeEqual(ENCODER.encode(expected), ENCODER.encode(submitted));
}

async function hashOwnerCode(code: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", ENCODER.encode(`buttondown-mcp-owner:${code}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Check the configured code on both access and refresh so rotating it revokes existing grants.
async function isCurrentOwner(env: OAuthEnv, props: unknown): Promise<boolean> {
  if (!isOwnerCodeConfigured(env.OWNER_CODE) || !props || typeof props !== "object") return false;
  const grant = props as Partial<OwnerGrant>;
  return grant.owner === true && typeof grant.codeHash === "string" &&
    /^[0-9a-f]{64}$/.test(grant.codeHash) && sameSecret(await hashOwnerCode(env.OWNER_CODE), grant.codeHash);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function browserHeaders(headers = new Headers()): Headers {
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://chatgpt.com https://claude.ai https://www.cursor.com http://127.0.0.1:* http://localhost:*");
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return headers;
}

function redirect(location: string, headers = new Headers()): Response {
  headers.set("Location", location);
  return new Response(null, { status: 303, headers: browserHeaders(headers) });
}

async function readOwnerForm(request: Request): Promise<URLSearchParams | null> {
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim();
  if (contentType !== "application/x-www-form-urlencoded" || !request.body) return null;
  const reader = request.body.getReader();
  const body = new Uint8Array(1024);
  let length = 0;

  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return new URLSearchParams(new TextDecoder().decode(body.subarray(0, length)));
    if (length + chunk.value.length > body.length) {
      await reader.cancel();
      return null;
    }
    body.set(chunk.value, length);
    length += chunk.value.length;
  }
}

async function authorize(request: Request, env: AuthEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== AUTHORIZE_PATH) return new Response(null, { status: 404 });
  if (!isOwnerCodeConfigured(env.OWNER_CODE)) return new Response("Owner connection code is not configured.", {
    status: 503,
    headers: browserHeaders(),
  });

  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const auth = await oauth.parseAuthRequest(request);
    if (!isAllowedRedirectUri(auth.redirectUri)) return new Response(null, { status: 400 });
    if (!auth.codeChallenge || auth.codeChallengeMethod !== "S256") {
      return redirect(authorizationErrorRedirect(auth, "invalid_request", "S256 PKCE is required."));
    }
    if (auth.scope.some((scope) => scope !== OWNER_SCOPE && scope !== "offline_access")) {
      return redirect(authorizationErrorRedirect(auth, "invalid_scope"));
    }

    const { clientName, redirectHost } = await oauth.describeConsent(auth);
    const { handle, headers } = await oauth.beginConsent(auth);
    headers.set("Content-Type", "text/html; charset=utf-8");
    const redirectHostName = (() => {
      try { return new URL(auth.redirectUri).hostname; } catch { return ""; }
    })();
    const loopbackWarning = redirectHostName === "127.0.0.1" || redirectHostName === "localhost"
      ? `<p>回调地址在这台电脑上（${escapeHtml(redirectHostName)}）。任何本机程序都可能收到这次授权，请确认是你自己发起的连接。</p>`
      : "";
    const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>连接 Buttondown MCP</title></head>
<body><main>
  <h1>连接 Buttondown MCP</h1>
  <p>应用 <strong>${escapeHtml(clientName)}</strong> 请求读取文章、保存草稿并以你的 Buttondown 账号发布。授权后将返回 <strong>${escapeHtml(redirectHost)}</strong>。</p>
  ${loopbackWarning}
  <form method="post" action="${AUTHORIZE_PATH}">
    <input type="hidden" name="handle" value="${escapeHtml(handle)}">
    <p><label for="owner_code">个人连接码</label>
    <input id="owner_code" name="owner_code" type="password" autocomplete="off" minlength="43" maxlength="43" required></p>
    <button name="decision" value="approve">授权连接</button>
    <button name="decision" value="deny" formnovalidate>取消</button>
  </form>
</main></body></html>`;
    return new Response(html, { headers: browserHeaders(headers) });
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  if (request.headers.get("Origin") !== url.origin) return new Response(null, { status: 403 });

  const form = await readOwnerForm(request);
  const handle = form?.get("handle");
  const decision = form?.get("decision");
  if (!handle || !OWNER_CODE_PATTERN.test(handle) || (decision !== "approve" && decision !== "deny")) {
    return new Response(null, { status: 400, headers: browserHeaders() });
  }

  const submitted = form?.get("owner_code");
  if (decision === "deny" || !isOwnerCodeConfigured(submitted) || !sameSecret(env.OWNER_CODE, submitted)) {
    const denial = await oauth.denyConsent(request, handle, decision === "approve"
      ? { description: "The owner connection code is incorrect." }
      : undefined);
    return redirect(denial.redirectTo, denial.headers);
  }

  const approved = await oauth.approveConsent(request, handle);
  const scope = [OWNER_SCOPE];
  if (approved.request.scope.includes("offline_access")) scope.push("offline_access");
  const props: OwnerGrant = { owner: true, codeHash: await hashOwnerCode(env.OWNER_CODE) };
  const completion = await oauth.completeAuthorization({
    request: approved.request,
    userId: OWNER_ID,
    scope,
    metadata: {},
    props,
  });
  return redirect(completion.redirectTo, approved.headers);
}

export function createOAuthProvider<Env extends OAuthEnv>(publicOrigin: string, apiHandler: McpHandler<Env>): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: MCP_PATH,
    apiHandler: {
      async fetch(request, env, context) {
        const auth = (context as typeof context & { auth: OAuthResourceAuth }).auth;
        if (auth?.userId !== OWNER_ID || !await isCurrentOwner(env, context.props)) {
          const challenge = `Bearer error="invalid_token", resource_metadata="${publicOrigin}${RESOURCE_METADATA_PATH}", scope="${OWNER_SCOPE}"`;
          return new Response(null, {
            status: 401,
            headers: { "Cache-Control": "no-store", "WWW-Authenticate": challenge },
          });
        }
        if (!auth.scope.includes(OWNER_SCOPE)) return insufficientScope(auth, [OWNER_SCOPE]);
        return apiHandler.fetch(request, env, context);
      },
    },
    defaultHandler: {
      async fetch(request, env) {
        try {
          return await authorize(request, env as Env & AuthEnv);
        } catch (error) {
          if (!(error instanceof AuthorizationError)) throw error;
          if (error.redirectTo) return redirect(error.redirectTo);
          return new Response("授权请求无效或已过期，请在客户端里重新连接。", {
            status: 400,
            headers: browserHeaders(new Headers({ "Content-Type": "text/plain; charset=utf-8" })),
          });
        }
      },
    },
    authorizeEndpoint: AUTHORIZE_PATH,
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    clientIdMetadataDocumentEnabled: false,
    clientRegistrationTTL: undefined,
    refreshTokenTTL: REFRESH_IDLE_SECONDS,
    refreshTokenIdleTTL: REFRESH_IDLE_SECONDS,
    scopesSupported: [OWNER_SCOPE, "offline_access"],
    requiredScopes: [OWNER_SCOPE],
    resourceMetadata: { resource: publicOrigin + MCP_PATH, resource_name: "Buttondown MCP" },
    clientRegistrationCallback({ clientMetadata }) {
      const callbacks = clientMetadata.redirect_uris;
      if (!Array.isArray(callbacks) || !callbacks.length || !callbacks.every((uri: unknown) =>
        typeof uri === "string" && isAllowedRedirectUri(uri))) {
        return { code: "invalid_redirect_uri", description: "Use a supported MCP client callback or a loopback /callback URL." };
      }
    },
    async tokenExchangeCallback({ env, props, userId }) {
      if (userId !== OWNER_ID || !await isCurrentOwner(env, props)) {
        throw new OAuthError("invalid_grant", { description: "Reconnect with the current owner connection code." });
      }
    },
  });
}
