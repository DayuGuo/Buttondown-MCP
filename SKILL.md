---
name: buttondown-mcp
description: 在 Cloudflare Workers 上安装、部署并连接个人 Buttondown MCP。用户要安装、部署、配置密钥，或把这个 newsletter MCP 接到 ChatGPT、Claude、Claude Code、Grok、Codex、Cursor 或其他远程 MCP 客户端时使用。Use when installing, deploying, or connecting this Buttondown MCP server.
---

# 安装 Buttondown MCP

这是本仓库唯一的安装说明。按顺序做完：检查环境、取发布标签 `v1.0.0` 的代码、部署到 Cloudflare Workers、由用户自己写入密钥、验证服务，最后把 MCP 接到用户指定的客户端。

可以放在 `~/.claude/skills/buttondown-mcp/SKILL.md`（Claude Code）、`~/.agents/skills/buttondown-mcp/SKILL.md`（Codex），或整份粘贴进任意对话。不要改用 `main` 分支上的另一份说明。

## 保密

代理必须遵守下面的规则。违反任何一条就停下来。

- 不要运行会把密钥打到终端记录里的命令，包括生成连接码的 `node -e`、`echo`、`printenv`，以及任何把密钥写进参数的命令。
- 不要让用户把 Buttondown API 密钥、个人连接码 `OWNER_CODE` 或访问令牌 `MCP_ACCESS_TOKEN` 贴进对话。
- 不要把这些值写进仓库、`wrangler.jsonc`、`wrangler.local.jsonc`、`.dev.vars`、`.env`、shell 历史或提交。
- 密钥只由用户在自己的终端里执行 `wrangler secret put` 时输入。Wrangler 会隐藏输入。不要用 `echo 密钥 | wrangler secret put`。
- 健康检查返回的 `true` / `false` 只表示某项密钥是否已配置，不是密钥本身。不要根据这些字段向用户索要密钥。

## 做完时的状态

- `https://<Worker 源站>/` 返回 `status: "ready"`，并且三项 `*_configured` 都是 `true`。
- 不带令牌访问 `https://<Worker 源站>/mcp` 返回 `401`。
- 用户在自己的终端跑通 `scripts/check-mcp.mjs`，看到下面六个工具名。
- 用户选中的客户端已经连上这个 URL。

Worker 源站是 `https://` 加主机名，没有路径，也没有末尾斜杠。MCP 地址永远是源站加上 `/mcp`。

## 1. 检查前提

逐项检查。缺任何一项就停下来，告诉用户缺什么，不要跳过。

1. Node.js 24 或更新版本。运行 `node -v`。主版本小于 24 时，请用户从 <https://nodejs.org/> 安装 Node.js 24 或更新版本，装好后重新开始。不要忽略 `package.json` 里的 `engines`。
2. Git 可用。
3. pnpm 必须是 `11.25.0`。运行：

   ```sh
   corepack enable
   corepack prepare pnpm@11.25.0 --activate
   pnpm -v
   ```

   输出必须是 `11.25.0`。Wrangler 不需要全局安装，它在仓库的开发依赖里。
4. 用户有一个能创建 Worker 和 KV 的 Cloudflare 账号。这一步先确认有账号即可。不要向用户要 API Token，也不要在克隆和 `pnpm install` 之前运行 `wrangler`：项目依赖还没装，`pnpm exec wrangler` 会失败。
5. 用户有 Buttondown 账号，并且能打开 API 密钥页面。密钥本身这一步还不创建。

## 2. 取 v1.0.0 的代码

只使用发布标签 `v1.0.0`，不要部署 `main` 或其他分支。

```sh
git clone --depth 1 --branch v1.0.0 https://github.com/DayuGuo/Buttondown-MCP.git
cd Buttondown-MCP
```

如果标签不存在，克隆会失败。停下来告诉用户：仓库所有者需要在合并后的发布提交上创建 git 标签 `v1.0.0`。不要改克隆默认分支。

如果当前目录已经是这个仓库，运行 `git describe --tags --exact-match`。结果不是 `v1.0.0` 就停下来，不要在别的提交上部署。工作区里已跟踪文件有未提交改动时也停下来。`wrangler.local.jsonc` 被 gitignore，不算未提交改动。

## 3. 安装依赖

在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
```

## 4. 登录 Cloudflare，再写本地 Wrangler 配置

后面的命令都在仓库根目录运行。登录交给用户在自己的终端完成。不要向用户要 API Token。

```sh
pnpm exec wrangler login
pnpm exec wrangler whoami
```

`whoami` 打印已登录即可。它不显示 workers.dev 子域名；子域名以后面 `pnpm run deploy` 打印的 URL 为准。如果它要求重新登录，停下来等用户完成浏览器登录。

```sh
cp wrangler.jsonc wrangler.local.jsonc
```

只改 `wrangler.local.jsonc`。不要把这次安装的改动提交进 `wrangler.jsonc`。

创建 OAuth 用的 KV，并让 Wrangler 把命名空间 id 写回已有的 `OAUTH_KV` 绑定：

```sh
pnpm exec wrangler kv namespace create buttondown-mcp-oauth-kv --config wrangler.local.jsonc --binding OAUTH_KV
```

然后打开 `wrangler.local.jsonc`，确认 `kv_namespaces` 仍然只有一项，`binding` 仍是 `OAUTH_KV`，并且 `id` 已变成真实的命名空间 id。这个 id 不是密钥。如果出现第二个绑定，删掉它，只保留 `OAUTH_KV` 那一项。没有 `--binding OAUTH_KV` 时，Wrangler 可能按命名空间名字另加一个绑定，真正部署时会因为 `OAUTH_KV` 缺少 `id` 而失败。`pnpm run build` 的 dry-run 不会检查这个 id，不能拿它当部署成功。

## 5. 让用户创建 Buttondown 密钥

请用户在 Buttondown 打开 **API → Keys → New**，按 <https://docs.buttondown.com/api-authentication> 创建一把专用密钥：

- **Emails**：Read & write
- **Sending**：Enabled
- 其余权限：**None**

用户只把这把密钥输入到下一步的 `wrangler secret put` 提示里。不要让用户把它贴进对话。

## 6. 第一次部署，并修正源站

如果 Wrangler 询问是否注册 workers.dev 子域名，把终端交给用户回答。不要替用户编一个子域名。这个提示出现在部署时，不是创建 KV 时。

```sh
pnpm run deploy
```

从输出里找到部署后的 `https://….workers.dev` 地址。把 `wrangler.local.jsonc` 里的 `PUBLIC_ORIGIN` 改成这个源站：保留 `https://` 和主机名。末尾一个斜杠可以保留，服务器会忽略它。不要带路径、查询串或用户名。主机名里的第一段要和同一个文件里的 `name` 一致；默认是 `buttondown-mcp`。改完再部署一次：

```sh
pnpm run deploy
```

用户如果改用自定义域名，`PUBLIC_ORIGIN` 必须是那个自定义源站，并且域名要在 Cloudflare 里接到这个 Worker。本服务只认一个源站。用另一个主机名访问时，`GET /` 会返回 `404` 和 `"status": "misconfigured"`。

## 7. 由用户写入三项密钥

停下来，把下面的说明交给用户，等用户说三项都已写完。仍在仓库根目录。代理不要自己执行会打印密钥的命令。

用户在自己的终端、仓库根目录里生成两个不同的值。每个值都是 32 字节的 base64url，长度 43，字符只含 `A–Z`、`a–z`、`0–9`、`_`、`-`。两个值不能相同。把它们存进密码管理器。

```sh
node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'
```

运行两次。第一次的结果是个人连接码，只用于 OAuth 授权页和下面的 `OWNER_CODE`。第二次的结果是访问令牌，只用于 `MCP_ACCESS_TOKEN` 和稍后的客户端。

然后由用户自己运行，并在隐藏的提示符里粘贴对应的值。Buttondown 密钥粘贴到第一项：

```sh
pnpm exec wrangler secret put BUTTONDOWN_API_KEY --config wrangler.local.jsonc
pnpm exec wrangler secret put OWNER_CODE --config wrangler.local.jsonc
pnpm exec wrangler secret put MCP_ACCESS_TOKEN --config wrangler.local.jsonc
```

不要把值放进命令参数，不要写进配置文件。写完后用户只回复「三项密钥已经写好」，不要回复密钥内容。

更换 `OWNER_CODE` 会使已有的 OAuth 授权失效。更换 `MCP_ACCESS_TOKEN` 会使使用访问令牌的客户端失效。两项必须保持不同；如果它们相同，服务会拒绝把连接码当作访问令牌，健康检查里的 `access_token_configured` 会是 `false`。

## 8. 验证

代理可以运行不带密钥的检查。把 `<origin>` 换成第 6 步的源站。

```sh
curl -sS "https://<origin>/"
```

不要加 `-f`。源站写错时 HTTP 状态是 404，`-f` 会藏住正文里的 `misconfigured`。

期望类似：

```json
{"name":"Buttondown MCP","endpoint":"/mcp","status":"ready","buttondown_api_key_configured":true,"owner_code_configured":true,"access_token_configured":true}
```

- `misconfigured`：打开的主机和 `PUBLIC_ORIGIN` 不一致。改配置后重新 `pnpm run deploy`。
- `setup_required`：某一项是 `false`。请用户只重做那一项 `wrangler secret put`。`access_token_configured` 为 `false` 时，访问令牌长度不是 43，或者它和个人连接码相同。请用户另生成一个不同的值再写入。不要让用户出示原来的值。

```sh
curl -sS -D - -o /dev/null -X POST "https://<origin>/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"setup-check","version":"1.0.0"}}}'
```

期望 HTTP `401`，并且 `WWW-Authenticate` 里有 `resource_metadata`。

带令牌的工具调用由用户在自己的终端运行。代理不要运行，也不要看到令牌。用户把访问令牌读进环境变量后执行：

在 bash 或 zsh 里运行。`read -rs` 不会显示输入；粘贴访问令牌后按回车。

```sh
read -rs BUTTONDOWN_MCP_ACCESS_TOKEN
export BUTTONDOWN_MCP_ACCESS_TOKEN
export MCP_URL="https://<origin>/mcp"
node scripts/check-mcp.mjs
unset BUTTONDOWN_MCP_ACCESS_TOKEN
```

成功时只打印这六个名字：

```text
list_articles
get_article
create_article_draft
update_article_draft
preview_article_publish
publish_article
```

用户可以把这份名单贴回来。名单里不应该出现令牌。若脚本失败，用户只告诉代理 HTTP 状态或「失败」，不要粘贴含令牌的报错。

安装过程不要 `git add` 或提交。`git status` 不应出现密钥文件。`wrangler.local.jsonc`、`.dev.vars` 和 `.env` 已被忽略。

## 9. 连接到客户端

先问用户要用哪一个客户端，只走对应的一节。MCP 地址都是 `https://<origin>/mcp`。

OAuth 客户端在授权页输入个人连接码。页面上的连接码字段是密码框。使用本机回调时，页面会提示任何本机程序都可能收到这次授权，用户需要确认是自己发起的。

本服务公开动态客户端注册（DCR），不公开 Client ID Metadata Document（CIMD）。客户端若同时提供 CIMD 和 DCR，选择 DCR 或 “Automatic registration”。选择 CIMD 会失败。也可以不走 OAuth，改发 `Authorization: Bearer <访问令牌>`。

### ChatGPT

步骤核对自 OpenAI 帮助中心《Connecting custom MCP servers in ChatGPT》（<https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt>）和 OAuth 说明（<https://developers.openai.com/plugins/build/auth>）。

当前 Plugins 流程不需要先打开 Developer Mode。帮助中心写明：完整的自定义 MCP 在 ChatGPT 网页版的 Business、Enterprise 和 Edu 上提供，不在手机端提供。工作区管理员可以限制谁能创建插件。Business 只有管理员和所有者能创建并发布；Enterprise / Edu 可以由管理员用 RBAC 授权成员创建连接。

1. 打开 **Plugins**。
2. 点加号，再点 **Add custom MCP server**。
3. 填写名称，描述可以不填。
4. 在 **Connection** 填 `https://<origin>/mcp`。
5. 认证选 **OAuth**。客户端注册选 **Dynamic client registration**，不要选 CIMD。
6. 阅读风险提示，勾选 **I understand and want to continue**。
7. 点 **Create as a plugin**，核对发现的工具。
8. 浏览器打开本 Worker 的授权页时，用户在页面里输入个人连接码。
9. 安装插件。新对话里输入 `@`，选中它。

如果工作区仍是帮助中心所说的旧版应用界面：从工作区设置或用户设置进入 **Apps → Create**，填写同一个端点，选择 OAuth，**Scan Tools**，完成授权提示后再 **Create**。

### Claude

网页、桌面、Cowork 和手机上的远程连接器走同一套账号连接。步骤核对自：

- <https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp>（2026-12-06）
- <https://claude.com/docs/connectors/custom/add-unlisted>
- <https://claude.com/docs/connectors/building/authentication>
- Claude Code：<https://code.claude.com/docs/en/mcp>

Claude 从 Anthropic 的云访问这个 Worker，所以地址必须是公网 HTTPS，端口 443。不要把这个远程服务写进 `claude_desktop_config.json`；那个文件只给本机 stdio 服务使用。

Free、Pro、Max、Ultra 个人计划：

1. 打开 **Customize → Connectors**。
2. 点 **+ Add**，再点 **Add custom connector**。
3. 填 `https://<origin>/mcp`。
4. 核对名称。
5. 登录方式选 **OAuth**。OAuth 客户端选 **Automatic registration (DCR)** 或 **Register automatically**。不要选 **Claude's OAuth client (CIMD)**，也不要选 **Your own OAuth client**。
6. 添加后点 **Connect**。授权页里输入个人连接码。

Team 和 Enterprise 由 Owner 为组织添加自定义连接器，URL 和 DCR 的选法相同。本服务只有一个所有者：知道个人连接码的人才能在授权页上同意。

不想用 OAuth 时，用静态请求头。帮助中心写明：对话框若没有 API key，就选 **No sign-in**，再在请求头里添加。头名是 `Authorization`，值是 `Bearer ` 加上访问令牌。用户只在 Claude 的表单里输入。Claude 的开发文档说明 `authorization` 是可直接使用的标准头名。

Claude Code 优先用 OAuth，这样令牌不会进 shell 历史：

```sh
claude mcp add --transport http buttondown https://<origin>/mcp
```

然后运行 `claude mcp list`。状态若是 `! Needs authentication`，启动 `claude`，在 `/mcp` 里完成登录。浏览器打开授权页，用户输入个人连接码。Claude Code 的回调是任意端口的 `http://127.0.0.1/callback` 或 `http://localhost/callback`，授权页会显示本机回调警告。

也可以由用户自己在终端加静态头。不要让代理执行含真实令牌的命令，也不要提交带令牌的 `.mcp.json`：

```sh
claude mcp add --transport http buttondown https://<origin>/mcp \
  --header "Authorization: Bearer <访问令牌>"
```

这是官方 HTTP 示例的参数顺序。`claude mcp list` 显示 `✔ Connected` 即已连上。

### Grok

下面几处都按当时的官方文档核对过。grok.com 的自定义连接器页面没有写出 OAuth 回调地址，也没有单独的 API key 字段；这一点是文档限制，不是猜测。

**grok.com**（<https://docs.grok.com/grok/connectors>，2026-10-10）：

1. 打开 <https://grok.com/connectors>。
2. 点 **New Connector**，再选 **Custom**。
3. 填 `https://<origin>/mcp`，并完成对话框要求的认证。

如果对话框走 OAuth，用户在授权页输入个人连接码。本服务只接受下面「允许的回调」里的地址。文档没有公布 grok.com 的回调；若注册被拒绝，改用能发送 Bearer 头的入口（API、`grok mcp add` 或 Grok Bot），不要为了迁就未知回调而放开所有 HTTPS 地址。

**Grok Business / Enterprise**（<https://docs.grok.com/grok/connector-management>，2026-11-23）：团队管理员登录 <https://console.x.ai>，选中团队，进入 **Grok Business → Connectors**，点 **+ Add Connector**，选 **Other**，填 MCP 地址并完成认证。

**xAI API**（<https://docs.grok.com/developers/tools/remote-mcp>，2026-12-09）：只支持 Streamable HTTP 和 SSE。本服务是 `/mcp` 上的 Streamable HTTP，没有单独的 SSE 路径。`authorization` 参数会放到发往 MCP 服务器的 Authorization 头里。令牌放在调用方自己的密钥存储里，不要写进源码。

**Grok 终端**（<https://docs.grok.com/build/features/mcp-servers>，2026-11-23）：

```sh
grok mcp add --transport http buttondown https://<origin>/mcp --header "Authorization: Bearer ${BUTTONDOWN_MCP_ACCESS_TOKEN}"
```

文档使用 `${API_TOKEN}` 这种环境变量替换。用户在自己的 shell 里导出变量。去掉 `--header` 时，终端会走 OAuth 并打开浏览器，用户在授权页输入个人连接码。配置文件是 `~/.grok/config.toml`，只写 URL，不写令牌：

```toml
[mcp_servers.buttondown]
url = "https://<origin>/mcp"
```

用 `grok mcp list` 和 `grok mcp doctor buttondown` 检查。

**Grok Bot 桌面**（<https://docs.grok.com/grok-bot/computer-and-apps>，2026-12-09；认证能力见 <https://docs.grok.com/grok-bot/mcp>，2026-12-02）：在 Connect apps 底部选 **Add a custom connector**。填写 Name。Type 选 **Remote HTTPS**。Server URL 填 `https://<origin>/mcp`。可选 HTTP 头：名称为 `Authorization`，值为 `Bearer ` 加上访问令牌，只填在这个表单里。OAuth Client ID 留空，让它走动态注册。然后 **Add plugin**。文档写明支持 OAuth 2.1 + PKCE、动态注册、CIMD 和静态 Bearer。本服务支持动态注册和 Bearer，不支持 CIMD。

### Codex CLI

步骤核对自 <https://developers.openai.com/codex/mcp>（2026-12-12）。配置在 `~/.codex/config.toml`；受信任的项目也可以用项目里的 `.codex/config.toml`。CLI 和 IDE 扩展共用这份配置。

用环境变量提供令牌，不要在文件里写 `bearer_token`，也不要写入令牌原文：

```toml
[mcp_servers.buttondown]
url = "https://<origin>/mcp"
bearer_token_env_var = "BUTTONDOWN_MCP_ACCESS_TOKEN"
```

用户在启动 Codex 的 shell 里导出 `BUTTONDOWN_MCP_ACCESS_TOKEN`。Codex 会把它作为 `Authorization: Bearer` 发送。

或者走 OAuth。本服务不公布 CIMD，Codex 的默认 `auto` 会在没有 CIMD 时使用 DCR。本服务的授权响应带 `iss`，因此 Codex 使用 `http://127.0.0.1:<端口>/callback`：

```sh
codex mcp add buttondown --url https://<origin>/mcp
codex mcp login buttondown --oauth-client-registration dcr
```

用户在授权页输入个人连接码。没有本地浏览器时：

```sh
codex mcp login buttondown --no-browser --oauth-client-registration dcr
```

用户在浏览器打开打印出的授权 URL，再把完整的回调 URL 粘回 Codex 的终端提示。那个回调 URL 含有授权码，只粘给 Codex，不要粘进这份对话。

IDE 扩展：打开齿轮菜单，选 **MCP servers**，**Add server**，类型选 **Streamable HTTP**，填 URL，保存后 **Restart extension**。需要登录时点 **Authenticate**。

用 `codex mcp list` 检查。在 Codex TUI 里用 `/mcp` 查看。

### Cursor 以及其他 Streamable HTTP 客户端

Cursor / Agents Window 的配置核对自 <https://cursor.com/docs/mcp>（页面标注更新于 2026-12-09）。该页说明用 `mcp.json` 配置远程 HTTP，在侧边栏 **Customize** 里开关服务器，并写明这两条 OAuth 回调，本服务都接受：

- `https://www.cursor.com/agents/mcp/oauth/callback`（网页和云端代理）
- `http://localhost:8787/callback`（桌面）

全局文件是 `~/.cursor/mcp.json`，项目文件是 `.cursor/mcp.json`。用环境变量，避免把令牌提交进项目文件：

```json
{
  "mcpServers": {
    "buttondown": {
      "url": "https://<origin>/mcp",
      "headers": {
        "Authorization": "Bearer ${env:BUTTONDOWN_MCP_ACCESS_TOKEN}"
      }
    }
  }
}
```

文档写明 `headers` 会展开 `${env:NAME}`。用户在自己的环境里设置 `BUTTONDOWN_MCP_ACCESS_TOKEN`。

走 OAuth 时删掉 `headers`。Cursor 会以公开客户端做动态注册并打开授权页，用户输入个人连接码。文档同时说明：托管的 Cloud Agents 不读 `~/.cursor/mcp.json`，它们使用网页应用里配置的服务器。云端要用时，在那个界面添加同一个 URL，并同样选择 OAuth 或 Bearer 头。

同一文档还说明终端可以用 `grok mcp add` 和 `config.toml`，并会读取 `~/.cursor/mcp.json`。终端的命令已写在 Grok 一节。

其他任何支持远程 MCP 的客户端：

- 地址：`https://<origin>/mcp`
- 传输：Streamable HTTP。有的客户端把它标成 `http` 或 `streamable-http`。
- 认证二选一。Bearer：请求头 `Authorization: Bearer <访问令牌>`。OAuth：授权码加 S256 PKCE、公开客户端、动态注册、scope `buttondown`，回调必须在下面的允许列表里。资源指示器就是这个 MCP 地址。发现入口是 `401` 的 `WWW-Authenticate: resource_metadata`，以及 `/.well-known/oauth-protected-resource/mcp`。
- 只支持 CIMD、不能改用 DCR 的客户端无法完成 OAuth。改用 Bearer 头。
- 本服务没有单独的 SSE 地址。只能 POST 到 `/mcp`。只支持旧版 SSE、不能对这个地址发 Streamable HTTP 的客户端连不上。

允许的 OAuth 回调只有这些。注册或授权时不在列表里的地址会被拒绝：

- `https://chatgpt.com/connector_platform_oauth_redirect`
- `https://chatgpt.com/connector/oauth/<callback_id>`，`callback_id` 只含字母、数字、`_` 和 `-`
- `https://claude.ai/api/mcp/auth_callback`
- `https://www.cursor.com/agents/mcp/oauth/callback`
- `http://127.0.0.1` 或 `http://localhost`，任意端口，路径是 `/callback`，或 `/callback/` 后再加一段字母、数字、`_`、`-`。不能带用户名、查询串或片段。`https://127.0.0.1` 不可以。

## 10. 试一次只读操作

连接之后，请用户在那个客户端里说：「用 Buttondown MCP 列出草稿。」这会调用 `list_articles`。发布前必须先预览，并且等用户明确同意后再调用 `publish_article`。不要为了测试而创建或发布文章，除非用户要求。

## 排错

| 现象 | 处理 |
| --- | --- |
| `GET /` 是 `misconfigured` | `PUBLIC_ORIGIN` 和浏览器里的源站不一致。改 `wrangler.local.jsonc` 后重新部署。 |
| `GET /` 是 `setup_required` | 看哪一项 `*_configured` 是 `false`，只重做那一项 `wrangler secret put`。 |
| 部署报 `OAUTH_KV` 缺少 `id` | KV 那一步没有写回本地配置。把 id 放进现有的 `OAUTH_KV` 绑定。 |
| `/mcp` 无令牌时返回 `401` | 这是正常的。 |
| OAuth 注册或授权返回 400 | 客户端的回调不在允许列表里。改用 Bearer，或让客户端使用列表中的回调。不要放开任意 HTTPS 回调。 |
| 客户端坚持用 CIMD | 改选 DCR，或改用 Bearer。 |
