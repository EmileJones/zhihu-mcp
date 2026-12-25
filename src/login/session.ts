import { setTimeout as delay } from "node:timers/promises";
import { BrowserSession } from "../browser/session.js";
import type { AppConfig } from "../config/types.js";
import { withZhihuPage } from "../zhihu/pages/work-page.js";
import { createQrCodeDisplay, createQrCodeImage } from "./qrcode.js";

export type LoginMode = "ui" | "qrcode" | "qrcode-image";

export async function runLogin(
  mode: LoginMode, config: Pick<AppConfig, "browser" | "login">, outputDir?: string,
): Promise<void> {
  const { storageStatePath } = config.browser;
  const { timeoutMs: loginTimeoutMs } = config.login;
  const cancelled = new AbortController();
  const cancel = () => cancelled.abort();
  const timeoutError = new Error(
    `登录超时：${loginTimeoutMs / 1_000} 秒内未完成知乎登录，未保存新的登录状态。请重新运行登录命令。`,
  );
  let session: BrowserSession | undefined;
  let qrImage: Awaited<ReturnType<typeof createQrCodeImage>> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    session = await BrowserSession.launch(undefined, mode === "ui");
    cancelled.signal.throwIfAborted();
    const pageId = await session.createPage(cancel);
    if (mode === "ui") {
      console.log("请在弹出的知乎页面登录。检测到登录成功后将自动保存并关闭浏览器。");
    }
    try {
      const status = await withZhihuPage(session, pageId, undefined, work => work.signIn().open(20_000));
      if (status !== undefined && status >= 400) console.error(`知乎登录页返回 HTTP ${status}。`);
    } catch {
      cancelled.signal.throwIfAborted();
      console.error("知乎登录页未加载完成。");
    }

    cancelled.signal.throwIfAborted();
    timeout = setTimeout(() => {
      cancelled.abort(timeoutError);
      void session?.close().catch(() => undefined);
    }, loginTimeoutMs);
    if (mode === "qrcode-image") qrImage = await createQrCodeImage(console.log, outputDir);
    const onPending = mode === "qrcode" ? createQrCodeDisplay(console.log) : qrImage?.onPending;
    await waitForZhihuLogin(session, pageId, cancelled.signal, onPending);
    cancelled.signal.throwIfAborted();
    clearTimeout(timeout);
    await session.saveStorageState(storageStatePath);
    console.log(`登录状态已保存到 ${storageStatePath}`);
  } catch (error) {
    if (cancelled.signal.reason === timeoutError) throw timeoutError;
    if (!cancelled.signal.aborted) throw error;
    console.error("登录已取消，未保存新的登录状态。");
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    try {
      await session?.close();
    } finally {
      await qrImage?.close();
    }
  }
}

export async function waitForZhihuLogin(
  session: BrowserSession, pageId: string, signal: AbortSignal, onPending?: (qrImage?: Buffer) => Promise<void>,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const loggedIn = await withZhihuPage(session, pageId, undefined, async work => {
      const signIn = work.signIn();
      if (await signIn.isLoggedIn()) return true;
      signal.throwIfAborted();
      if (onPending) await onPending(await signIn.captureQrCode());
      return false;
    });
    if (loggedIn) return;
    await delay(1_000, undefined, { signal });
  }
}
