import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

export interface McpTool {
  readonly name: string;
  register(server: McpServer): void;
}

export type ToolDefinition<Input extends z.ZodObject, Output extends z.ZodObject> = {
  name: string;
  description: string;
  inputSchema: Input;
  outputSchema: Output;
  execute(input: z.output<Input>): Promise<z.input<Output>>;
  mapError?: (error: unknown) => { code: string; message: string } | undefined;
};

export function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  definition: ToolDefinition<Input, Output>,
): McpTool {
  return {
    name: definition.name,
    register(server) {
      const { name, description, inputSchema, outputSchema, execute } = definition;
      const handler = async (input: unknown) => {
        try {
          const result: Record<string, unknown> = outputSchema.parse(await execute(input as z.output<Input>));
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (error) {
          const problem = definition.mapError?.(error) ??
            { code: "internal_error", message: "The tool could not complete the operation" };
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(problem) }],
          };
        }
      };
      server.registerTool<z.ZodObject, z.ZodObject>(name, { description, inputSchema, outputSchema }, handler);
    },
  };
}
