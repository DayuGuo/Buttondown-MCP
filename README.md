# Buttondown MCP

在 Cloudflare Workers 上运行一个 Buttondown MCP，用来管理一份 newsletter 的草稿、预览和发布。客户端通过 Streamable HTTP 连接 `/mcp`。所有者可以用 OAuth 授权页上的个人连接码登录，也可以给客户端单独的访问令牌。Buttondown API 密钥只放在 Cloudflare 上。

## 用智能体安装

把下面这一条命令的输出保存成技能文件。它对应发布标签 `v1.0.0`。如果返回 404，说明这个标签还没有发布。

```sh
curl -fsSL https://raw.githubusercontent.com/DayuGuo/Buttondown-MCP/v1.0.0/SKILL.md -o SKILL.md
```

Claude Code 把文件放到 `~/.claude/skills/buttondown-mcp/SKILL.md`，Codex 放到 `~/.agents/skills/buttondown-mcp/SKILL.md`，然后让代理按这份技能安装。也可以不保存文件：打开 <https://raw.githubusercontent.com/DayuGuo/Buttondown-MCP/v1.0.0/SKILL.md>，全选复制，粘贴到任意对话里，并写上：「请按上面的技能，带我完成 Buttondown MCP 的安装、部署和连接。」安装、部署、密钥和各个客户端的步骤都以这份技能为准。

## 工具

| 工具 | 用途 |
| --- | --- |
| `list_articles` | 按页查找草稿和已发布文章。 |
| `get_article` | 查看文章内容、状态与归档链接。 |
| `create_article_draft` | 保存一篇草稿。 |
| `update_article_draft` | 修改现有草稿。 |
| `preview_article_publish` | 核对正文、发布方式和受众，生成对应版本的预览凭据。 |
| `publish_article` | 对已确认的草稿执行发布并返回 Buttondown 状态。 |

`archive_only` 把文章公开到网页归档，不发邮件。`email` 按草稿当前设置发给相应订阅者，并保留原有的归档可见性。Buttondown 可能先返回排队状态，稍后可用 `get_article` 检查实际进度。[Buttondown 发布 API](https://docs.buttondown.com/api-emails-publish)

### 示例提示词

> 用 Buttondown MCP 把下面的 Markdown 保存为草稿，标题为《十二月更新》。
>
> 预览《十二月更新》发布到公开网页归档的效果。等我确认后再发布。

## 请求流程

```mermaid
flowchart LR
    A[MCP 客户端] -->|OAuth 或访问令牌，Streamable HTTP| B[Cloudflare Worker]
    B --> C[OAuth KV]
    B -->|已验证请求| D[Durable Object]
    D -->|Buttondown API| E[Newsletter]
```

OAuth 使用动态客户端注册、S256 PKCE 和个人连接码，并且只接受技能文档里列出的回调地址。访问令牌是另一项密钥，通过 `Authorization: Bearer` 使用，不能和个人连接码相同。两项密钥以及 Buttondown API 密钥都用 `wrangler secret put` 写入，不放进仓库。预览凭据绑定文章内容、版本、受众设置和发布方式。Durable Object 对 MCP 草稿修改和发布请求排队，发布请求附带 Buttondown 幂等键。直接在 Buttondown 后台编辑同一草稿时，请保存并重新预览后再发布。[Cloudflare MCP 指南](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/) [MCP 授权说明](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) [Buttondown 幂等键](https://docs.buttondown.com/api-idempotency-keys)

`pnpm test` 构建 Worker，并使用模拟 Buttondown API 测试 OAuth、访问令牌、草稿和发布。`pnpm run build` 执行部署预检。
