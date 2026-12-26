import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpProvider } from "./entity/tool.js";

export function createMcpServer(providers: readonly McpProvider[]): McpServer {
  const tools = providers.flatMap(provider => provider.getTools());
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate MCP tool name: ${tool.name}`);
    names.add(tool.name);
  }
  const server = new McpServer({ name: "zhihu-search", version: "0.1.0" });
  for (const tool of tools) tool.register(server);
  return server;
}
