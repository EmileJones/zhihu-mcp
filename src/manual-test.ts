import { existsSync } from "node:fs";
import { BrowserSession } from "./browser/session.js";
import { getConfig } from "./config/index.js";
import { withZhihuPage } from "./zhihu/pages/work-page.js";

async function main(): Promise<void> {
  const { storageStatePath } = getConfig().browser;
  if (!existsSync(storageStatePath)) {
    throw new Error(`找不到登录快照 ${storageStatePath}。请先运行 npm run login。`);
  }

  const session = await BrowserSession.launch(storageStatePath, true);
  const finished = Promise.withResolvers<void>();
  let stopping = false;
  const stop = () => {
    stopping = true;
    finished.resolve();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const pageId = await session.createPage(stop);
    console.log("已加载登录快照。请在浏览器中手动测试，关闭测试标签页或按 Ctrl+C 退出。");
    void withZhihuPage(session, pageId, undefined, async work => {
      const httpStatus = await work.home().openForManualCheck(20_000);
      if (httpStatus === undefined || httpStatus >= 400) {
        const status = httpStatus === undefined ? "未收到页面响应" : `HTTP ${httpStatus}`;
        console.error(`知乎首页加载结果为 ${status}，可继续在浏览器中检查。`);
      }
    }).catch(() => {
      if (!stopping) console.error("知乎首页未加载完成，可在浏览器中继续检查或重试。");
    });
    await finished.promise;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await session.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`zhihu-manual-test: ${error instanceof Error ? error.message : "启动失败"}\n`);
  process.exitCode = 1;
});
