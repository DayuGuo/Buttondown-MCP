# Buttondown MCP

在 ChatGPT 网页版管理一个 Buttondown newsletter。支持 Markdown 或 HTML 草稿、发布预览、公开网页归档和向订阅者发送。服务运行于 Cloudflare Workers，使用 Streamable HTTP 和 OAuth。

## 在 ChatGPT 中使用

打开 **Plugins → Add → Add custom MCP server**，填写 `https://你的-Worker-域名/mcp`。认证选 **OAuth**，客户端注册选 **Dynamic client registration**。创建并安装插件，随后在普通聊天中用 `@Buttondown MCP` 选择它。OAuth 页面会要求输入部署时设置的个人连接码。

工作区需要允许自定义 MCP 及写入操作。OpenAI 官方列出的完整支持范围是 Business、Enterprise 和 Edu 网页版，实际可用操作受账号和工作区权限约束。 [ChatGPT 自定义 MCP 接入说明](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

### 示例提示词

> 用 Buttondown MCP 把下面的 Markdown 保存为草稿，标题为《十二月更新》。
>
> 预览《十二月更新》发布到公开网页归档的效果。等我确认后再发布。

| 工具 | 用途 |
| --- | --- |
| `list_articles` | 按页查找草稿和已发布文章。 |
| `get_article` | 查看文章内容、状态与归档链接。 |
| `create_article_draft` | 保存一篇草稿。 |
| `update_article_draft` | 修改现有草稿。 |
| `preview_article_publish` | 核对正文、发布方式和受众，生成对应版本的预览凭据。 |
| `publish_article` | 对已确认的草稿执行发布并返回 Buttondown 状态。 |

`archive_only` 把文章公开到网页归档，不发邮件。`email` 按草稿当前设置发给相应订阅者，并保留原有的归档可见性。Buttondown 可能先返回排队状态，稍后可用 `get_article` 检查实际进度。 [Buttondown 发布 API](https://docs.buttondown.com/api-emails-publish)

## 部署自己的实例

1. 安装 Node.js 24+ 和 pnpm 11.25.0，运行 `pnpm install --frozen-lockfile`。
2. 在 Buttondown 的 **API → Keys → New** 创建专用密钥。将 **Emails** 设为 **Read & write**，将 **Sending** 设为 **Enabled**，其余权限选 **None**。 [Buttondown 密钥权限](https://docs.buttondown.com/api-authentication)
3. 登录 Cloudflare，为 OAuth 创建 KV。根据命令输出，把命名空间 ID 填入 `wrangler.local.jsonc` 的 `OAUTH_KV` 绑定。将 `PUBLIC_ORIGIN` 改为实际 HTTPS 根地址，不带路径或末尾斜杠。若调整 Worker 名称，与该地址保持一致。

   ```sh
   cp wrangler.jsonc wrangler.local.jsonc
   pnpm exec wrangler login
   pnpm exec wrangler kv namespace create buttondown-mcp-oauth-kv --config wrangler.local.jsonc
   ```

4. 生成个人连接码，保存在密码管理器中。将该值和 Buttondown API 密钥分别录入 Cloudflare。Worker 收到两项密钥后才开放 OAuth 和工具端点。

   ```sh
   node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
   pnpm run deploy
   pnpm exec wrangler secret put OWNER_CODE --config wrangler.local.jsonc
   pnpm exec wrangler secret put BUTTONDOWN_API_KEY --config wrangler.local.jsonc
   ```

5. 浏览 Worker 根地址确认状态为 `ready`，再按上面的流程连接 ChatGPT。只把连接码输入该 Worker 的 OAuth 授权页。更换 `OWNER_CODE` 会让现有授权失效，随后可在 ChatGPT 中重新连接。

## 请求流程

```mermaid
flowchart LR
    A[ChatGPT 网页] -->|OAuth 与 Streamable HTTP| B[Cloudflare Worker]
    B --> C[OAuth KV]
    B -->|已验证请求| D[Durable Object]
    D -->|Buttondown API| E[Newsletter]
```

Worker 使用动态客户端注册、S256 PKCE 和个人连接码。专用 API 密钥只在 Cloudflare 侧使用。预览凭据绑定文章内容、版本、受众设置和发布方式。Durable Object 对 MCP 草稿修改和发布请求排队，发布请求附带 Buttondown 幂等键。直接在 Buttondown 后台编辑同一草稿时，请保存并重新预览后再发布。 [Cloudflare MCP 指南](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/) [OpenAI OAuth 指南](https://developers.openai.com/plugins/build/auth) [Buttondown 幂等键](https://docs.buttondown.com/api-idempotency-keys)

`pnpm test` 构建 Worker，并使用模拟 Buttondown API 测试 OAuth、草稿和发布。 `pnpm run build` 执行部署预检。
