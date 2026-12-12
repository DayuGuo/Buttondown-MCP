import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

test("ChatGPT OAuth allows the owner to discover and call the deployed Worker tools", async (t) => {
  const origin = "https://buttondown-mcp.example.test";
  const resource = `${origin}/mcp`;
  const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
  const ownerCode = randomBytes(32).toString("base64url");
  const accessToken = randomBytes(32).toString("base64url");
  const script = await readFile(new URL("../dist/worker.js", import.meta.url), "utf8");
  const kvPersist = await mkdtemp(join(tmpdir(), "buttondown-mcp-test-"));
  const options = (code) => convertV4MiniflareOptions({
    modules: true,
    script,
    compatibilityDate: "2026-05-01",
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    bindings: { PUBLIC_ORIGIN: origin, OWNER_CODE: code, MCP_ACCESS_TOKEN: accessToken, BUTTONDOWN_API_KEY: "mock-api-key" },
    kvNamespaces: ["OAUTH_KV"],
    kvPersist,
    durableObjects: { ARTICLE_TOOLS: { className: "ArticleTools", useSQLite: true } },
    outboundService: async (request) => {
      const url = new URL(request.url);
      assert.equal(request.method, "GET");
      assert.equal(url.origin + url.pathname, "https://api.buttondown.com/v1/emails");
      assert.equal(request.headers.get("Authorization"), "Token mock-api-key");
      return Response.json({ count: 0, results: [], next: null });
    },
  });
  const mf = new Miniflare(options(ownerCode));
  t.after(async () => {
    await mf.dispose();
    await rm(kvPersist, { recursive: true, force: true });
  });
  const send = (path, init) => mf.dispatchFetch(new URL(path, origin).href, { ...init, redirect: "manual" });
  const root = await send("/");
  assert.equal(root.status, 200);
  assert.deepEqual(await root.json(), {
    name: "Buttondown MCP",
    endpoint: "/mcp",
    status: "ready",
    buttondown_api_key_configured: true,
    owner_code_configured: true,
    access_token_configured: true,
  });
  const wrongHost = await mf.dispatchFetch("https://wrong.example/");
  assert.equal(wrongHost.status, 404);
  assert.equal((await wrongHost.json()).status, "misconfigured");
  const anonymous = await send(resource, { method: "POST" });
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("WWW-Authenticate"), /resource_metadata/);
  const metadata = await send("/.well-known/oauth-protected-resource/mcp").then(response => response.json());
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.authorization_servers, [origin]);
  const issuer = await send("/.well-known/oauth-authorization-server").then(response => response.json());
  assert.equal(issuer.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(issuer.code_challenge_methods_supported, ["S256"]);

  const register = (redirectUri) => send("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "<Test client>", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
    }),
  });
  assert.equal((await register("https://example.test/redirect")).status, 400);
  assert.equal((await register("http://127.0.0.1.evil.test/callback")).status, 400);
  assert.equal((await register("https://www.cursor.com.evil.test/agents/mcp/oauth/callback")).status, 400);
  assert.equal((await register("http://127.0.0.1:3118/callback/../../etc")).status, 400);
  for (const redirectUri of [
    "https://claude.ai/api/mcp/auth_callback",
    "https://www.cursor.com/agents/mcp/oauth/callback",
    "http://127.0.0.1:3118/callback",
    "http://localhost:8787/callback",
    "http://127.0.0.1:54321/callback/XuuuHAzzHOni",
  ]) {
    assert.equal((await register(redirectUri)).status, 201, redirectUri);
  }
  const registration = await register(callback);
  assert.equal(registration.status, 201);
  const { client_id } = await registration.json();
  const verifier = randomBytes(32).toString("base64url");
  const loopbackCallback = "http://127.0.0.1:3118/callback";
  const loopbackRegistration = await register(loopbackCallback);
  const { client_id: loopbackClient } = await loopbackRegistration.json();
  const loopbackPage = await send(`/authorize?${new URLSearchParams({
    client_id: loopbackClient, redirect_uri: loopbackCallback, resource, scope: "buttondown", state: "loop",
    response_type: "code", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  })}`);
  assert.equal(loopbackPage.status, 200);
  assert.match(await loopbackPage.text(), /本机程序/);
  assert.match(loopbackPage.headers.get("content-security-policy"), /http:\/\/127\.0\.0\.1:\*/);
  const parameters = new URLSearchParams({
    client_id, redirect_uri: callback, resource, scope: "buttondown offline_access", state: "test-state",
    response_type: "code", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const startConsent = async () => {
    const page = await send(`/authorize?${parameters}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /&#60;Test client&#62;/);
    assert.doesNotMatch(html, /本机程序/);
    const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
    assert.ok(handle);
    const cookie = page.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return (owner_code, headers = { Origin: origin, Cookie: cookie }) => send("/authorize", {
      method: "POST", headers, body: new URLSearchParams({ handle, decision: "approve", owner_code }),
    });
  };
  const deny = await startConsent();
  const denied = await deny(randomBytes(32).toString("base64url"));
  assert.equal(new URL(denied.headers.get("Location")).searchParams.get("error"), "access_denied");
  const approve = await startConsent();
  assert.equal((await approve(ownerCode, { Origin: origin })).status, 400);
  const accepted = await approve(ownerCode);
  assert.equal(accepted.status, 303);
  const redirect = new URL(accepted.headers.get("Location"));
  assert.equal(redirect.origin + redirect.pathname, callback);
  assert.equal(redirect.searchParams.get("state"), "test-state");
  assert.equal(redirect.searchParams.get("iss"), origin);
  const code = redirect.searchParams.get("code");
  assert.ok(code);

  const tokenRequest = (parameters) => send("/token", {
    method: "POST", body: new URLSearchParams({ client_id, resource, ...parameters }),
  });
  const exchange = await tokenRequest({ grant_type: "authorization_code", code,
    code_verifier: verifier, redirect_uri: callback });
  assert.equal(exchange.status, 200);
  const tokens = await exchange.json();
  assert.deepEqual(tokens.scope.split(" ").sort(), ["buttondown", "offline_access"]);
  const client = new Client({ name: "test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    fetch: (url, init) => send(String(url), init),
  });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 6);
    assert.equal(tools.find(tool => tool.name === "publish_article").annotations.destructiveHint, true);
    const result = await client.callTool({ name: "list_articles", arguments: {} });
    assert.ok(!result.isError, result.content[0]?.text);
    assert.deepEqual(result.structuredContent, { articles: [], count: 0, next_page: null });
  } finally {
    await client.close();
  }

  const bearerClient = new Client({ name: "bearer-test", version: "1" });
  const bearerTransport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}`, Origin: "https://claude.ai" } },
    fetch: (url, init) => send(String(url), init),
  });
  await bearerClient.connect(bearerTransport);
  try {
    const listed = await bearerClient.listTools();
    assert.equal(listed.tools.length, 6);
  } finally {
    await bearerClient.close();
  }
  assert.equal((await send(resource, {
    method: "POST", headers: { Authorization: `Bearer ${ownerCode}`, Origin: "https://claude.ai" },
  })).status, 401);

  const refresh = (refresh_token) => tokenRequest({ grant_type: "refresh_token", refresh_token });
  const refreshed = await refresh(tokens.refresh_token);
  assert.equal(refreshed.status, 200);
  const active = await refreshed.json();
  await mf.setOptions(options(randomBytes(32).toString("base64url")));
  const revoked = await send(resource, {
    method: "POST", headers: { Authorization: `Bearer ${active.access_token}` },
  });
  assert.equal(revoked.status, 401);
  assert.equal((await refresh(active.refresh_token)).status, 400);
  const bearerAfterRotation = new Client({ name: "bearer-after-rotation", version: "1" });
  const bearerAfterTransport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    fetch: (url, init) => send(String(url), init),
  });
  await bearerAfterRotation.connect(bearerAfterTransport);
  try {
    assert.equal((await bearerAfterRotation.listTools()).tools.length, 6);
  } finally {
    await bearerAfterRotation.close();
  }
});

test("unset or empty access tokens do not authorize, and PUBLIC_ORIGIN ignores one trailing slash", async (t) => {
  const origin = "https://buttondown-mcp.example.test";
  const code = randomBytes(32).toString("base64url");
  const presented = randomBytes(32).toString("base64url");
  const script = await readFile(new URL("../dist/worker.js", import.meta.url), "utf8");
  const kvPersist = await mkdtemp(join(tmpdir(), "buttondown-mcp-test-"));
  const initialize = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "setup-check", version: "1.0.0" } },
    }),
  };
  const options = (bindings) => convertV4MiniflareOptions({
    modules: true,
    script,
    compatibilityDate: "2026-05-01",
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    bindings: { PUBLIC_ORIGIN: `${origin}/`, ...bindings },
    kvNamespaces: ["OAUTH_KV"],
    kvPersist,
    durableObjects: { ARTICLE_TOOLS: { className: "ArticleTools", useSQLite: true } },
  });
  const mf = new Miniflare(options({ OWNER_CODE: code, BUTTONDOWN_API_KEY: "mock-api-key" }));
  t.after(async () => {
    await mf.dispose();
    await rm(kvPersist, { recursive: true, force: true });
  });
  const assertUnauthorized = async (authorization) => {
    const headers = { ...initialize.headers };
    if (authorization) headers.Authorization = authorization;
    const response = await mf.dispatchFetch(`${origin}/mcp`, { ...initialize, headers });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("WWW-Authenticate") ?? "", /resource_metadata/);
    assert.equal((await response.text()).includes(code), false);
  };
  const health = await mf.dispatchFetch(`${origin}/`).then((response) => response.json());
  assert.equal(health.status, "ready");
  assert.equal(health.owner_code_configured, true);
  assert.equal(health.access_token_configured, false);
  assert.equal(JSON.stringify(health).includes(code), false);
  await assertUnauthorized();
  await assertUnauthorized(`Bearer ${presented}`);
  await assertUnauthorized(`Bearer ${code}`);
  await assertUnauthorized("Bearer ");
  for (const accessToken of ["", "short", code]) {
    await mf.setOptions(options({
      OWNER_CODE: code, BUTTONDOWN_API_KEY: "mock-api-key", MCP_ACCESS_TOKEN: accessToken,
    }));
    const configured = await mf.dispatchFetch(`${origin}/`).then((response) => response.json());
    assert.equal(configured.status, "ready");
    assert.equal(configured.access_token_configured, false);
    await assertUnauthorized(`Bearer ${presented}`);
    await assertUnauthorized(`Bearer ${accessToken}`);
    await assertUnauthorized(`Bearer ${code}`);
  }
  await mf.setOptions(options({
    PUBLIC_ORIGIN: `${origin}/mcp`, OWNER_CODE: code, BUTTONDOWN_API_KEY: "mock-api-key",
  }));
  const misconfigured = await mf.dispatchFetch(`${origin}/`);
  assert.equal(misconfigured.status, 404);
  assert.equal((await misconfigured.json()).status, "misconfigured");
  await mf.setOptions(options({ OWNER_CODE: code }));
  const incomplete = await mf.dispatchFetch(`${origin}/`).then((response) => response.json());
  assert.equal(incomplete.status, "setup_required");
  assert.equal(incomplete.buttondown_api_key_configured, false);
  assert.equal(incomplete.access_token_configured, false);
});
