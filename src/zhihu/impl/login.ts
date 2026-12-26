import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { PNG } from "pngjs";
import { toBuffer } from "qrcode";
import { BrowserSession } from "./browser/index.js";
import type { LoginOptions, QrLoginOptions } from "../entity/login.js";
import { ZhihuError } from "../error/index.js";
import { withZhihuTab, type ZhihuTabBinding } from "./pages/zhihu-tab.js";

const jsQR: typeof import("jsqr").default = createRequire(import.meta.url)("jsqr");
const navigationTimeoutMs = 20_000;
const qrReadyTimeoutMs = 20_000;
const pollIntervalMs = 1_000;

type LoginRequest = [options: LoginOptions, mode: "browser"] | [options: QrLoginOptions, mode: "qr"];

export async function runZhihuLogin(...[options, mode]: LoginRequest): Promise<void> {
  const cancelled = new AbortController();
  const pageClosed = new ZhihuError("login_cancelled", "登录窗口已关闭，未保存新的登录状态。");
  const signal = options.signal ? AbortSignal.any([options.signal, cancelled.signal]) : cancelled.signal;
  signal.throwIfAborted();
  const session = await BrowserSession.launch(undefined, mode === "browser");
  const closeOnAbort = () => { void session.close().catch(() => undefined); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener("abort", closeOnAbort, { once: true });
  try {
    signal.throwIfAborted();
    const pageId = await session.createPage(() => cancelled.abort(pageClosed));
    const binding: ZhihuTabBinding = {};
    const status = await withZhihuTab(session, pageId, undefined, tab => tab.signIn().open(navigationTimeoutMs), binding);
    signal.throwIfAborted();
    if (status === undefined || status >= 400) options.onNavigationIssue?.(status);

    timer = setTimeout(() => {
      cancelled.abort(new ZhihuError("request_timeout",
        `登录超时：${options.timeoutMs / 1_000} 秒内未完成知乎登录，未保存新的登录状态。`));
    }, options.timeoutMs);
    const publishQr = mode === "qr" ? createQrPublisher(options.onQrCode) : undefined;
    await waitForLogin(session, pageId, binding, signal, publishQr);
    signal.throwIfAborted();
    clearTimeout(timer);
    signal.removeEventListener("abort", closeOnAbort);
    await session.saveStorageState(options.storageStatePath);
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", closeOnAbort);
    await session.close();
  }
}

async function waitForLogin(
  session: BrowserSession, pageId: string, binding: ZhihuTabBinding, signal: AbortSignal,
  publishQr: ((image: Buffer | undefined) => Promise<void>) | undefined,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const state = await withZhihuTab(session, pageId, undefined, async tab => {
      const signIn = tab.signIn();
      if (await signIn.isLoggedIn()) return { loggedIn: true };
      return { loggedIn: false, image: publishQr ? await signIn.captureQrCode() : undefined };
    }, binding);
    signal.throwIfAborted();
    if (state.loggedIn) return;
    if (publishQr) await publishQr(state.image);
    await delay(pollIntervalMs, undefined, { signal });
  }
}

function createQrPublisher(onQrCode: QrLoginOptions["onQrCode"]) {
  const started = performance.now();
  let lastPayload: Buffer | undefined;
  return async (image: Buffer | undefined) => {
    const decoded = image && decodeQrCode(image);
    if (!decoded) {
      if (!lastPayload && performance.now() - started >= qrReadyTimeoutMs) {
        throw new ZhihuError("qr_unavailable", "知乎登录页未提供可读取的二维码。请重试，或使用浏览器窗口登录。");
      }
      return;
    }
    const payload = Buffer.from(decoded.binaryData);
    if (lastPayload?.equals(payload)) return;
    const data = await toBuffer([{ data: payload, mode: "byte" }], { margin: 4, scale: 8 });
    await onQrCode({ mimeType: "image/png", data });
    lastPayload = payload;
  };
}

function decodeQrCode(image: Buffer) {
  const { data, width, height } = PNG.sync.read(image);
  return jsQR(new Uint8ClampedArray(data), width, height);
}
