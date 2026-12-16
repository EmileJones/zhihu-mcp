import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { BrowserSession } from "./browser/session.js";
import { getConfig } from "./config/index.js";
import { createMcpServer } from "./mcp/server.js";
import { BrowserZhihuClient } from "./zhihu/browser-client.js";
import { ZhihuMcpClient } from "./zhihu/mcp-client.js";

async function startStdio(provider: ZhihuMcpClient, close: () => Promise<void>): Promise<void> {
  const server = createMcpServer([provider]);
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
  provider: ZhihuMcpClient, host: string, port: number, apiKey: string | undefined,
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
      const server = createMcpServer([provider]);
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

async function main(): Promise<void> {
  const config = getConfig();
  const browser = await BrowserSession.launch(config.browser.storageStatePath, config.browser.headed);
  let zhihu: BrowserZhihuClient | undefined;
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      const results = await Promise.allSettled([zhihu?.close(), browser.close()]);
      if (results.some(result => result.status === "rejected")) process.exitCode = 1;
    })();
    return closing;
  };
  try {
    zhihu = new BrowserZhihuClient(browser, config);
    const provider = new ZhihuMcpClient(zhihu);
    const { transport, host, port, apiKey } = config.server;
    if (transport === "stdio") await startStdio(provider, close);
    else await startHttp(provider, host, port, apiKey, close);
  } catch (error) {
    await close();
    throw error;
  }
}

main().catch((error: unknown) => {
  reportError("startup", error);
  process.exitCode = 1;
});
