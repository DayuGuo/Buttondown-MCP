import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedRedirectUri } from "../src/redirects.ts";

const allowed = [
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://chatgpt.com/connector/oauth/callback-id_1",
  "https://claude.ai/api/mcp/auth_callback",
  "https://www.cursor.com/agents/mcp/oauth/callback",
  "http://127.0.0.1/callback",
  "http://127.0.0.1:3118/callback",
  "http://localhost:8787/callback",
  "http://127.0.0.1:54321/callback/XuuuHAzzHOni",
  "http://localhost:65535/callback/server_1",
];

const rejected = [
  "https://example.test/redirect",
  "https://chatgpt.com.evil.test/connector_platform_oauth_redirect",
  "https://chatgpt.com/connector_platform_oauth_redirect.evil",
  "https://chatgpt.com/connector_platform_oauth_redirect/",
  "https://chatgpt.com/connector/oauth/id/extra",
  "https://claude.ai.evil.test/api/mcp/auth_callback",
  "https://claude.ai/api/mcp/auth_callback/extra",
  "https://www.cursor.com.evil.test/agents/mcp/oauth/callback",
  "https://cursor.com/agents/mcp/oauth/callback",
  "http://127.0.0.1.evil.test/callback",
  "http://user@127.0.0.1/callback",
  "http://127.0.0.1:3118/callback?next=https://evil.test",
  "http://127.0.0.1:3118/callback#fragment",
  "http://127.0.0.1:3118/callback/../../etc",
  "http://127.0.0.1:3118/callback/a/b",
  "https://127.0.0.1:3118/callback",
  "http://127.0.0.1:0/callback",
  "http://127.0.0.1:3118/oauth/callback",
  "http://[::1]:3118/callback",
];

test("redirect allowlist accepts documented clients and loopback callbacks", () => {
  for (const uri of allowed) assert.equal(isAllowedRedirectUri(uri), true, uri);
  for (const uri of rejected) assert.equal(isAllowedRedirectUri(uri), false, uri);
});
