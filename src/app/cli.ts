import { existsSync } from "node:fs";
import { getConfig, type AppConfig } from "../config.js";
import {
  loginCheckFailure, loginInBrowser, loginWithQrCode, openHomeForManualCheck, openZhihuClient,
} from "../zhihu/index.js";
import { createQrImageOutput, writeTerminalQrCode } from "./qr-output.js";
import { serve } from "./serve.js";

const usage = `用法：node dist/index.js <命令>
  serve [--transport http|stdio]
  login --browser
  login --qr terminal
  login --qr image [--output-dir <目录>]
  login-check
  manual-check`;

type Command =
  | { name: "help" }
  | { name: "serve"; transport?: AppConfig["server"]["transport"] }
  | { name: "login"; mode: "browser" | "terminal" | "image"; outputDir?: string }
  | { name: "login-check" }
  | { name: "manual-check" };

function parseCommand(args: string[]): Command | undefined {
  const [name, option, value, outputOption, outputDir] = args;
  if (args.length === 0 || (args.length === 1 && (name === "--help" || name === "-h"))) return { name: "help" };
  switch (name) {
    case "serve":
      if (args.length === 1) return { name };
      if (args.length === 3 && option === "--transport" && (value === "http" || value === "stdio")) {
        return { name, transport: value };
      }
      break;
    case "login":
      if (args.length === 2 && option === "--browser") return { name, mode: "browser" };
      if (option === "--qr") {
        if (args.length === 3 && (value === "terminal" || value === "image")) return { name, mode: value };
        if (args.length === 5 && value === "image" && outputOption === "--output-dir" &&
            outputDir?.trim() && !outputDir.startsWith("--")) return { name, mode: value, outputDir };
      }
      break;
    case "login-check":
    case "manual-check":
      if (args.length === 1) return { name };
  }
}

export async function runCli(args: string[]): Promise<void> {
  const command = parseCommand(args);
  if (!command) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  switch (command.name) {
    case "help":
      console.log(usage);
      break;
    case "serve":
      await serve(getConfig(), command.transport);
      break;
    case "login":
      await login(command.mode, command.outputDir);
      break;
    case "login-check":
      await loginCheck();
      break;
    case "manual-check":
      await manualCheck();
      break;
  }
}

async function login(mode: "browser" | "terminal" | "image", outputDir?: string): Promise<void> {
  const config = getConfig();
  const { storageStatePath } = config.browser;
  await withStopSignal(async signal => {
    const options = {
      storageStatePath, timeoutMs: config.login.timeoutMs, signal,
      onNavigationIssue(status: number | undefined) {
        if (status === undefined) console.error("知乎登录页未加载完成。");
        else console.error(`知乎登录页返回 HTTP ${status}。`);
      },
    };
    try {
      if (mode === "browser") {
        console.log("请在弹出的知乎页面登录。检测到登录成功后将自动保存并关闭浏览器。");
        await loginInBrowser(options);
      } else if (mode === "terminal") {
        await loginWithQrCode({ ...options, onQrCode: image => writeTerminalQrCode(image.data) });
      } else {
        const output = await createQrImageOutput(outputDir);
        try {
          await loginWithQrCode({ ...options, onQrCode: image => output.write(image.data) });
        } finally {
          await output.close();
        }
      }
      console.log(`登录状态已保存到 ${storageStatePath}`);
    } catch (error) {
      if (!signal.aborted) throw error;
      console.error("登录已取消，未保存新的登录状态。");
      process.exitCode = 1;
    }
  });
}

async function loginCheck(): Promise<void> {
  const result = await (async () => {
    const { browser, pageCache } = getConfig();
    const zhihu = await openZhihuClient({ browser, pageCache });
    try {
      return await zhihu.checkLogin();
    } finally {
      await Promise.allSettled([zhihu.close()]);
    }
  })().catch(loginCheckFailure);
  console.log(JSON.stringify(result));
  process.exitCode = result.status === "logged_in" ? 0 : 1;
}

async function manualCheck(): Promise<void> {
  const { storageStatePath } = getConfig().browser;
  if (!existsSync(storageStatePath)) {
    throw new Error(`找不到登录快照 ${storageStatePath}。请先运行 npm run cli -- login --browser。`);
  }
  await withStopSignal(async signal => {
    console.log("已加载登录快照。请在浏览器中手动测试，关闭测试标签页或按 Ctrl+C 退出。");
    await openHomeForManualCheck({
      storageStatePath, signal,
      onNavigation(status) {
        if (signal.aborted) return;
        if (status === undefined) console.error("知乎首页未加载完成，可在浏览器中继续检查或重试。");
        else if (status >= 400) console.error(`知乎首页加载结果为 HTTP ${status}，可继续在浏览器中检查。`);
      },
    });
  });
}

async function withStopSignal(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await action(controller.signal);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
