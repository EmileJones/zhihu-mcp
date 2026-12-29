import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppConfig } from "../config.js";
import { createMcpServer, createZhihuTools, type McpProvider } from "../mcp/index.js";
import { openZhihuClient } from "../zhihu/index.js";

async function startStdio(tools: McpProvider, close: () => Promise<void>): Promise<void> {
  const server = createMcpServer([tools]);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.stdin.off("end", stop);
    const results = await Promise.allSettled([server.close(), close()]);
    if (results.some(result => result.status === "rejected")) process.exitCode = 1;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
  server.server.onclose = () => { void stop(); };
  try {
    await server.connect(new StdioServerTransport());
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startHttp(
  tools: McpProvider, host: string, port: number, apiKey: string | undefined,
  close: () => Promise<void>,
): Promise<void> {
  const expectedKey = apiKey === undefined ? undefined : createHash("sha256").update(apiKey).digest();
  const http = createServer(async (request, response) => {
    if (request.url?.split("?", 1)[0] !== "/mcp") {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.origin !== undefined) {
      response.writeHead(403).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (expectedKey) {
      const authorization = request.headersDistinct.authorization;
      const suppliedKey = authorization?.length === 1
        ? /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization[0])?.[1]
        : undefined;
      if (!suppliedKey || !timingSafeEqual(expectedKey, createHash("sha256").update(suppliedKey).digest())) {
        response.writeHead(401, { "WWW-Authenticate": 'Bearer realm="zhihu-mcp"' }).end();
        return;
      }
    }

    try {
      const server = createMcpServer([tools]);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      response.once("close", () => {
        void server.close().catch(error => reportError("HTTP request cleanup", error));
      });
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      reportError("HTTP request", error);
      if (!response.headersSent) response.writeHead(500).end();
      else response.destroy();
    }
  });
  http.listen(port, host);
  await once(http, "listening");

  const stop = () => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    http.close();
    http.closeAllConnections();
    void close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stderr.write(`zhihu-search HTTP listening on ${host}:${port}/mcp\n`);
}

function reportError(context: string, error: unknown): void {
  process.stderr.write(`zhihu-search ${context}: ${error instanceof Error ? error.message : String(error)}\n`);
}

export async function serve(config: AppConfig, override?: AppConfig["server"]["transport"]): Promise<void> {
  const zhihu = await openZhihuClient({ browser: config.browser, pageCache: config.pageCache });
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= zhihu.close().catch(error => {
      reportError("cleanup", error);
      process.exitCode = 1;
    });
    return closing;
  };
  try {
    const tools = createZhihuTools(zhihu, config.tools.getAnswer.commentLimit);
    const { transport, host, port, apiKey } = config.server;
    if ((override ?? transport) === "stdio") await startStdio(tools, close);
    else await startHttp(tools, host, port, apiKey, close);
  } catch (error) {
    await close();
    throw error;
  }
}
