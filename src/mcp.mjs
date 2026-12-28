import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getGmailAccessToken } from "./gmail-auth.mjs";

// The only tools this app may call. Anything else (for example Gmail send) is refused before a connection opens.
export const ALLOWED_TOOLS = Object.freeze({
  notion: Object.freeze(["API-patch-block-children"]),
  gmail: Object.freeze(["create_draft"]),
});

// A tool result only counts as done when the response confirms it. Notion returns API errors as ordinary content.
const CONFIRMS_SUCCESS = {
  "API-patch-block-children": (data) => data?.object === "list" && Array.isArray(data.results),
  create_draft: (data) => Boolean(data?.id),
};

function interpret(tool, result, text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  const failed = result.isError || data?.object === "error" || (typeof data?.status === "number" && data.status >= 400);
  if (failed) throw new Error(data?.message ?? (text || `${tool} returned an error`));
  if (!CONFIRMS_SUCCESS[tool]?.(data)) {
    throw new Error(`${tool} did not confirm success. Check the target before retrying. Response: ${text.slice(0, 300)}`);
  }
  return data;
}

async function connectServer(server, config) {
  const client = new Client({ name: "groww-product-pulse", version: "1.0.0" });
  let transport;
  if (server === "notion") {
    if (!config.notion.token) throw new Error("NOTION_TOKEN is not set");
    transport = new StdioClientTransport({
      command: config.notion.command,
      args: config.notion.args,
      env: { ...process.env, NOTION_TOKEN: config.notion.token },
      stderr: "pipe",
    });
  } else if (config.gmail.stdioCommand) {
    transport = new StdioClientTransport({
      command: config.gmail.stdioCommand,
      args: config.gmail.stdioArgs,
      env: { ...process.env },
      stderr: "pipe",
    });
  } else {
    const token = await getGmailAccessToken(config);
    transport = new StreamableHTTPClientTransport(new URL(config.gmail.mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
  }
  await client.connect(transport);
  return client;
}

export async function callMcpTool({ server, tool, args, config }) {
  if (!ALLOWED_TOOLS[server]?.includes(tool)) {
    throw new Error(`${server}.${tool} is not an allowed action`);
  }
  const client = await connectServer(server, config);
  try {
    const { tools } = await client.listTools();
    if (!tools.some((item) => item.name === tool)) {
      throw new Error(`The ${server} MCP server does not offer ${tool}`);
    }
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    const data = interpret(tool, result, text);
    return { text, data };
  } finally {
    await client.close().catch(() => {});
  }
}
