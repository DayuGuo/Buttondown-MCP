import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const apiOrigin = "https://api.buttondown.com";
const apiVersion = "2026-11-10";
const encoder = new TextEncoder();

const articleId = z.string()
  .regex(/^(?:em_[a-z0-9]{26}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  .describe("Buttondown article ID returned by an article tool.");
const articleFields = {
  subject: z.string().trim().min(1).describe("Article title and email subject."),
  body: z.string().min(1).refine((body) => body.trim().length > 0)
    .describe("Complete article body in Markdown or HTML."),
  description: z.string().optional().describe("Description for the web archive and search engines."),
  slug: z.string().trim().min(1).optional().describe("Custom URL slug for the article in the web archive."),
};
const publishMode = z.enum(["archive_only", "email"])
  .describe("Publish to the public web archive only, or send to the draft's configured email audience with its existing archive visibility.");
type PublishMode = z.infer<typeof publishMode>;

const articleSummary = z.object({
  id: articleId,
  subject: z.string(),
  status: z.string(),
  slug: z.string().nullish(),
  absolute_url: z.string().nullish(),
  archival_mode: z.string().nullish(),
  modification_date: z.string().nullish(),
  publish_date: z.string().nullish(),
});
const articleContent = articleSummary.extend({
  body: z.string(),
  description: z.string().nullish(),
  canonical_url: z.string().nullish(),
});
const apiArticle = articleContent.extend({
  attachments: z.json().optional(),
  callouts: z.json().optional(),
  commenting_mode: z.json().optional(),
  featured: z.json().optional(),
  filters: z.json().optional(),
  image: z.json().optional(),
  metadata: z.json().optional(),
  related_email_ids: z.json().optional(),
  secondary_id: z.json().optional(),
  should_trigger_pay_per_email_billing: z.json().optional(),
  template: z.json().optional(),
});
type Article = z.infer<typeof apiArticle>;
const apiPage = z.object({
  results: z.array(articleSummary),
  count: z.number().int().nonnegative(),
  next: z.string().nullish(),
});
const apiError = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/) });
const tokenSchema = z.string().regex(/^[0-9a-f]{64}$/);

interface Options {
  apiKey: string;
  oauthScope?: string;
  fetcher?: typeof fetch;
  runMutation: <T>(operation: () => Promise<T>) => Promise<T>;
}

class ButtondownError extends Error {}

async function toolResult<T extends Record<string, unknown>>(
  operation: () => Promise<T>,
  fallback = "Could not complete the Buttondown request. Try again shortly.",
): Promise<CallToolResult> {
  try {
    const result = await operation();
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  } catch (error) {
    const text = error instanceof ButtondownError ? error.message : fallback;
    return { isError: true, content: [{ type: "text", text }] };
  }
}

function assertDraft(article: Article) {
  if (article.status !== "draft") {
    throw new ButtondownError(`This operation requires a draft. Buttondown reports status ${article.status}.`);
  }
}

function publishEffect(article: Article, mode: PublishMode) {
  if (mode === "archive_only") {
    return {
      archival_mode: "archive_only",
      subscriber_filters: null,
      effect: "Publish this article in the public web archive only.",
    };
  }
  if (article.archival_mode === "archive_only") {
    throw new ButtondownError("This draft is configured for the web archive only. Choose archive_only or change its delivery settings in Buttondown first.");
  }
  if (!article.archival_mode || article.filters == null) {
    throw new ButtondownError("Buttondown did not return the draft's delivery settings. Review them in Buttondown before sending.");
  }
  return {
    archival_mode: article.archival_mode,
    subscriber_filters: article.filters,
    effect: "Send this article to the draft's configured subscribers and retain its current web archive visibility.",
  };
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  });
}

async function previewToken(apiKey: string, article: Article, mode: PublishMode): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(apiKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const payload = encoder.encode(canonicalJson({ purpose: "buttondown-publish-v1", article, mode }));
  const signature = await crypto.subtle.sign("HMAC", key, payload);
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function failureMessage(status: number, code?: string): string {
  switch (status) {
    case 401: return "Buttondown rejected the API key. Check the Worker secret and the key in Buttondown.";
    case 403: return "Buttondown denied this operation. Check the API key's email and sending permissions.";
    case 404: return "Buttondown could not find that article or page in the configured newsletter.";
    case 429: return "Buttondown's API rate limit was reached. Wait before trying again.";
    default: return `Buttondown returned HTTP ${status}${code ? ` (${code})` : ""}.`;
  }
}

export function registerButtondownTools(server: McpServer, options: Options) {
  const fetcher = options.fetcher ?? fetch;
  const _meta = { securitySchemes: [{ type: "oauth2", scopes: [options.oauthScope ?? "buttondown"] }] };
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true };
  const uncertainCreate = "Could not confirm draft creation. Check the latest drafts in Buttondown before starting a new attempt.";
  const uncertainUpdate = "Could not confirm the draft update. Read the draft in Buttondown to check its current content.";
  const uncertainPublish = "Could not confirm publication. Read the article status in Buttondown before attempting to publish again.";

  async function request<S extends z.ZodType>(
    schema: S,
    path: string,
    method: "GET" | "POST" | "PATCH" = "GET",
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<z.infer<S>> {
    if (!options.apiKey) throw new ButtondownError("The Worker is missing its Buttondown API key.");
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Token ${options.apiKey}`,
      "X-API-Version": apiVersion,
    });
    if (body) headers.set("Content-Type", "application/json");
    if (idempotencyKey) headers.set("X-Idempotency-Key", idempotencyKey);
    const response = await fetcher(apiOrigin + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    const result: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      if (method !== "GET" && response.status >= 500) throw new Error("Unconfirmed Buttondown write");
      const parsed = apiError.safeParse(result);
      throw new ButtondownError(failureMessage(response.status, parsed.data?.code));
    }
    return schema.parse(result);
  }

  const articlePath = (id: string) => `/v1/emails/${encodeURIComponent(id)}`;
  const readArticle = (id: string) => request(apiArticle, articlePath(id));

  server.registerTool("list_articles", {
    title: "List Buttondown articles",
    description: "Find article IDs and statuses in the connected Buttondown newsletter, newest changes first.",
    inputSchema: z.strictObject({
      page: z.number().int().positive().optional().describe("Page number, starting at 1."),
      status: z.enum(["draft", "about_to_send", "scheduled", "in_flight", "sent", "imported", "errored"])
        .optional().describe("Filter by Buttondown status. Omit to list all statuses."),
    }),
    outputSchema: z.object({ articles: z.array(articleSummary), count: z.number(), next_page: z.number().nullable() }),
    annotations: readOnly,
    _meta,
  }, ({ page = 1, status }) => toolResult(async () => {
    const query = new URLSearchParams({ page: String(page), ordering: "-modification_date" });
    if (status) query.set("status", status);
    const result = await request(apiPage, `/v1/emails?${query}`);
    return { articles: result.results, count: result.count, next_page: result.next ? page + 1 : null };
  }));

  server.registerTool("get_article", {
    title: "Read a Buttondown article",
    description: "Read an article's complete body, status, web archive URL and visibility by its Buttondown ID.",
    inputSchema: z.strictObject({ article_id: articleId }),
    outputSchema: z.object({ article: articleContent }),
    annotations: readOnly,
    _meta,
  }, ({ article_id }) => toolResult(async () => ({ article: articleContent.parse(await readArticle(article_id)) })));

  server.registerTool("create_article_draft", {
    title: "Create a Buttondown draft",
    description: "Save a new private article draft in the connected Buttondown newsletter.",
    inputSchema: z.strictObject({
      ...articleFields,
      idempotency_key: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).optional()
        .describe("Optional unique key for this draft creation. Reuse it with identical fields for a retry."),
    }),
    outputSchema: z.object({ article: articleSummary }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
    _meta,
  }, ({ idempotency_key, ...fields }) => toolResult(() => options.runMutation(async () => {
    const article = await request(
      articleSummary, "/v1/emails", "POST", { ...fields, status: "draft" },
      `create-${idempotency_key ?? crypto.randomUUID()}`,
    );
    return { article };
  }), uncertainCreate));

  server.registerTool("update_article_draft", {
    title: "Edit a Buttondown draft",
    description: "Replace the supplied fields of an existing article draft. Omitted fields retain their current values.",
    inputSchema: z.strictObject({
      article_id: articleId,
      ...z.object(articleFields).partial().shape,
    }),
    outputSchema: z.object({ article: articleSummary }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: false },
    _meta,
  }, ({ article_id, ...fields }) => toolResult(() => options.runMutation(async () => {
    if (Object.keys(fields).length === 0) throw new ButtondownError("Provide at least one draft field to update.");
    const current = await readArticle(article_id);
    assertDraft(current);
    return { article: await request(articleSummary, articlePath(current.id), "PATCH", fields) };
  }), uncertainUpdate));

  server.registerTool("preview_article_publish", {
    title: "Preview Buttondown publication",
    description: "Review the current draft, selected publication mode and delivery effect. Present the preview to the user for approval before publishing.",
    inputSchema: z.strictObject({ article_id: articleId, mode: publishMode }),
    outputSchema: z.object({
      article: articleContent,
      mode: publishMode,
      archival_mode: z.string(),
      subscriber_filters: z.json().nullable(),
      effect: z.string(),
      preview_token: tokenSchema,
    }),
    annotations: readOnly,
    _meta,
  }, ({ article_id, mode }) => toolResult(async () => {
    const article = await readArticle(article_id);
    assertDraft(article);
    const effect = publishEffect(article, mode);
    return {
      article: articleContent.parse(article),
      mode,
      ...effect,
      preview_token: await previewToken(options.apiKey, article, mode),
    };
  }));

  server.registerTool("publish_article", {
    title: "Publish a Buttondown article",
    description: "Publish the exact reviewed draft using the approved archive or email mode. Call only after the user explicitly confirms that preview's content and delivery mode. Return the status reported by Buttondown.",
    inputSchema: z.strictObject({
      article_id: articleId,
      mode: publishMode,
      preview_token: tokenSchema.describe("Token returned by preview_article_publish for the draft and mode the user approved."),
    }),
    outputSchema: z.object({ article: articleSummary, mode: publishMode }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: true },
    _meta,
  }, ({ article_id, mode, preview_token }) => toolResult(() => options.runMutation(async () => {
    const current = await readArticle(article_id);
    assertDraft(current);
    publishEffect(current, mode);
    if (preview_token !== await previewToken(options.apiKey, current, mode)) {
      throw new ButtondownError("The draft or publication mode changed. Preview it again and get approval for the updated version.");
    }
    const payload = mode === "archive_only" ? { archival_mode: "archive_only" } : {};
    const article = await request(
      articleSummary, `${articlePath(current.id)}/publish`, "POST", payload, `publish-${preview_token}`,
    );
    return { article, mode };
  }), uncertainPublish));
}
