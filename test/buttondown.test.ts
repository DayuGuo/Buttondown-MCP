import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerButtondownTools } from "../src/buttondown.ts";

const articleId = "em_01h8xg4j3k2m1n0p9q8r7s6t5v";
const draft = {
  id: articleId,
  subject: "A small newsletter",
  body: "# Heading\n\nFirst paragraph.",
  status: "draft",
  archival_mode: "enabled_for_subscribers",
  absolute_url: "https://example.com/archive/small-newsletter/",
  modification_date: "2026-12-09T00:00:00Z",
  filters: { filters: [], groups: [], predicate: "and" },
};

async function fixture(t: TestContext) {
  const state = { article: { ...draft }, nextPublishFails: false };
  const calls: { method: string; url: URL; body: Record<string, string> | undefined; headers: Headers }[] = [];
  const server = new McpServer({ name: "buttondown-test", version: "0.1.0" });
  registerButtondownTools(server, {
    apiKey: "test-key",
    runMutation: (action) => action(),
    fetcher: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = request.body ? await request.json() as Record<string, string> : undefined;
      calls.push({ method: request.method, url, body, headers: request.headers });
      assert.equal(url.origin, "https://api.buttondown.com");
      assert.equal(request.headers.get("Authorization"), "Token test-key");
      assert.equal(request.headers.get("X-API-Version"), "2026-11-10");
      if (url.pathname === `/v1/emails/${articleId}/publish`) {
        if (state.nextPublishFails) {
          state.nextPublishFails = false;
          return Response.json({ code: "unexpected_failure" }, { status: 503 });
        }
        state.article = { ...state.article, ...body, status: "about_to_send" };
        return Response.json(state.article);
      }
      if (url.pathname === "/v1/emails" && request.method === "GET") {
        return Response.json({
          results: [state.article], count: 2, next: "https://api.buttondown.com/v1/emails?page=2",
        });
      }
      if (["POST", "PATCH"].includes(request.method)) state.article = { ...state.article, ...body };
      return Response.json(state.article);
    },
  });
  const client = new Client({ name: "test-client", version: "0.1.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const preview = async (mode: "archive_only" | "email") => {
    const result = await call("preview_article_publish", { article_id: articleId, mode });
    assert.equal(result.isError, undefined);
    const content = result.structuredContent as { preview_token: string; archival_mode: string };
    assert.match(content.preview_token, /^[0-9a-f]{64}$/);
    return content;
  };
  return { call, calls, client, preview, state };
}

test("draft creation, editing and list/read use distinct Buttondown operations", async (t) => {
  const { call, calls } = await fixture(t);
  const created = await call("create_article_draft", {
    subject: "新文章", body: "    保留行首空格", idempotency_key: "new-article",
  });
  assert.equal(created.isError, undefined);
  assert.deepEqual(calls[0].body, { subject: "新文章", body: "    保留行首空格", status: "draft" });
  assert.equal(calls[0].headers.get("X-Idempotency-Key"), "create-new-article");
  const edited = await call("update_article_draft", { article_id: articleId, body: "Updated" });
  assert.equal(edited.isError, undefined);
  assert.deepEqual(calls.slice(1).map(({ method }) => method), ["GET", "PATCH"]);
  assert.deepEqual(calls[2].body, { body: "Updated" });

  const listed = await call("list_articles", { status: "draft" });
  const content = listed.structuredContent as { next_page: number; articles: Record<string, unknown>[] };
  assert.equal(content.next_page, 2);
  assert.equal(content.articles[0].body, undefined);
  assert.equal(calls[3].url.searchParams.get("status"), "draft");
  const { article } = (await call("get_article", { article_id: articleId })).structuredContent as {
    article: { body: string };
  };
  assert.equal(article.body, "Updated");
});

test("archive-only publication sends the explicit Buttondown archive mode", async (t) => {
  const { call, calls, client, preview } = await fixture(t);
  const { tools } = await client.listTools();
  const published = tools.find((tool) => tool.name === "publish_article");
  assert.ok(published?.annotations?.destructiveHint);
  assert.ok(published.annotations.openWorldHint);
  assert.ok(published.outputSchema);

  const previewContent = await preview("archive_only");
  assert.equal(previewContent.archival_mode, "archive_only");
  const args = { article_id: articleId, mode: "archive_only", preview_token: previewContent.preview_token };
  const result = await call("publish_article", args);
  assert.equal(result.isError, undefined);
  assert.equal(calls[2].url.pathname, `/v1/emails/${articleId}/publish`);
  assert.deepEqual(calls[2].body, { archival_mode: "archive_only" });
  const repeated = await call("publish_article", args);
  assert.equal(repeated.isError, true);
  const edited = await call("update_article_draft", { article_id: articleId, body: "New version" });
  assert.equal(edited.isError, true);
  assert.equal(calls.filter(({ method }) => method !== "GET").length, 1);
});

test("the same email publication uses one idempotency key after an ambiguous response", async (t) => {
  const { call, calls, preview, state } = await fixture(t);
  const previewContent = await preview("email");
  assert.equal(previewContent.archival_mode, "enabled_for_subscribers");
  const args = { article_id: articleId, mode: "email", preview_token: previewContent.preview_token };
  state.nextPublishFails = true;
  assert.equal((await call("publish_article", args)).isError, true);
  assert.equal((await call("publish_article", args)).isError, undefined);
  const writes = calls.filter(({ method }) => method === "POST");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map(({ body }) => body), [{}, {}]);
  assert.equal(writes[0].headers.get("X-Idempotency-Key"), writes[1].headers.get("X-Idempotency-Key"));
});

test("publish rejects an approval for a different mode, body or subscriber filters", async (t) => {
  const { call, calls, preview, state } = await fixture(t);
  const original = await preview("email");
  const input = { article_id: articleId, mode: "email", preview_token: original.preview_token };
  assert.equal((await call("publish_article", { ...input, mode: "archive_only" })).isError, true);
  state.article = { ...draft, body: "Changed text" };
  assert.equal((await call("publish_article", input)).isError, true);
  state.article = { ...draft, filters: { ...draft.filters, predicate: "or" } };
  assert.equal((await call("publish_article", input)).isError, true);
  state.article = { ...draft, archival_mode: "archive_only" };
  assert.equal((await call("preview_article_publish", { article_id: articleId, mode: "email" })).isError, true);
  assert.ok(calls.every(({ method }) => method === "GET"));
});
