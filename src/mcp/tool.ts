import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

export interface McpTool {
  readonly name: string;
  register(server: McpServer): void;
}

export interface McpProvider {
  getTools(): readonly McpTool[];
}

export type ToolDefinition<Input extends z.ZodObject, Output extends z.ZodObject> = {
  name: string;
  description: string;
  inputSchema: Input;
  outputSchema: Output;
  execute(input: z.output<Input>): Promise<z.input<Output>>;
  mapError?: (error: unknown) => { code: string; message: string } | undefined;
};
