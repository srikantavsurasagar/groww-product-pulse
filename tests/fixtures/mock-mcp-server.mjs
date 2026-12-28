// Test-only MCP server (stdio). It records every tool call so tests can prove what was executed.
import { appendFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const tools = [
  {
    name: "API-patch-block-children",
    description: "Append blocks (mock)",
    inputSchema: { type: "object", properties: { block_id: { type: "string" }, children: { type: "array" } }, required: ["block_id", "children"] },
  },
  {
    name: "create_draft",
    description: "Create a draft (mock)",
    inputSchema: { type: "object", properties: { to: { type: "array" }, subject: { type: "string" }, body: { type: "string" } } },
  },
  {
    name: "send_message",
    description: "Must never be called by the app",
    inputSchema: { type: "object", properties: {} },
  },
];

const server = new Server({ name: "mock-mcp", version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  if (process.env.MOCK_MCP_LOG) appendFileSync(process.env.MOCK_MCP_LOG, `${JSON.stringify({ name, args })}\n`);
  if (name === "API-patch-block-children") {
    if (args.block_id === "page-expired") {
      return { content: [{ type: "text", text: JSON.stringify({ object: "error", status: 401, code: "unauthorized", message: "API token is invalid." }) }] };
    }
    return { content: [{ type: "text", text: JSON.stringify({ object: "list", results: args.children.map((child) => ({ object: "block", type: child.type })) }) }] };
  }
  if (name === "create_draft") {
    return { content: [{ type: "text", text: JSON.stringify({ id: "draft-mock-1", subject: args.subject }) }] };
  }
  return { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] };
});

await server.connect(new StdioServerTransport());
