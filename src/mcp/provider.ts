import type { McpTool } from "./tool.js";

export interface McpProvider {
  getTools(): readonly McpTool[];
}
