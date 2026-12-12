import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = process.env.MCP_URL;
const token = process.env.BUTTONDOWN_MCP_ACCESS_TOKEN;
if (!url || !token) {
  console.error("在这个终端里设置 MCP_URL 和 BUTTONDOWN_MCP_ACCESS_TOKEN 后再运行。不要把令牌贴进对话。");
  process.exit(1);
}

const client = new Client({ name: "buttondown-mcp-check", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  for (const tool of tools) console.log(tool.name);
} catch (error) {
  const message = error instanceof Error ? error.message : "request failed";
  console.error(message.includes(token) ? "认证请求失败。错误文本里包含访问令牌，已隐藏。" : message);
  process.exitCode = 1;
} finally {
  await client.close();
}
