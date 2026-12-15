import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BrowserSession } from "./browser/session.js";
import { readConfig } from "./config.js";
import { createMcpServer } from "./mcp/server.js";
import { BrowserZhihuClient } from "./zhihu/browser-client.js";
import { ZhihuMcpClient } from "./zhihu/mcp-client.js";

async function main(): Promise<void> {
  const config = readConfig();
  const browser = await BrowserSession.launch(config.storageStatePath, config.headed);
  try {
    const zhihu = new BrowserZhihuClient(browser, config);
    const server = createMcpServer([new ZhihuMcpClient(zhihu)]);
    const transport = new StdioServerTransport();
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      process.stdin.off("end", stop);
      const results = await Promise.allSettled([server.close(), zhihu.close(), browser.close()]);
      if (results.some(result => result.status === "rejected")) process.exitCode = 1;
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.stdin.once("end", stop);
    server.server.onclose = () => { void stop(); };
    try {
      await server.connect(transport);
    } catch (error) {
      await stop();
      throw error;
    }
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`zhihu-search: ${error instanceof Error ? error.message : "startup failed"}\n`);
  process.exitCode = 1;
});
