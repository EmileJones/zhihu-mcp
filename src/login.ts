import { createInterface } from "node:readline/promises";
import { zhihuOrigin } from "./browser/page.js";
import { BrowserSession } from "./browser/session.js";
import { readConfig } from "./config.js";

async function main(): Promise<void> {
  const { storageStatePath: path } = readConfig();
  const session = await BrowserSession.launch(undefined, true);
  const cancelled = new AbortController();
  const cancel = () => cancelled.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const pageId = await session.createPage(cancel);
    console.log("请在弹出的知乎页面手动登录。登录成功后保持窗口打开，回到终端按 Enter 保存。");
    try {
      const status = await session.withPage(pageId, async page => {
        const response = await page.goto(`${zhihuOrigin}/signin`, { waitUntil: "domcontentloaded", timeout: 20_000 });
        return response?.status();
      });
      if (status !== undefined && status >= 400) console.error(`知乎返回 HTTP ${status}，请在窗口中查看。`);
    } catch {
      if (!cancelled.signal.aborted) console.error("知乎登录页未加载完成，请在窗口中查看。");
    }

    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    terminal.once("close", cancel);
    try {
      await terminal.question("确认已登录后按 Enter：", { signal: cancelled.signal });
    } finally {
      terminal.off("close", cancel);
      terminal.close();
    }
    cancelled.signal.throwIfAborted();
    await session.saveStorageState(path);
    console.log(`登录状态已保存到 ${path}`);
  } catch (error) {
    if (!cancelled.signal.aborted) throw error;
    console.error("登录已取消，未保存新的登录状态。");
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    await session.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`zhihu-login: ${error instanceof Error ? error.message : "startup failed"}\n`);
  process.exitCode = 1;
});
