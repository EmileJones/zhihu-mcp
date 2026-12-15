import { createRequire } from "node:module";
import { errors, type Page } from "playwright";
import { PNG } from "pngjs";
import { toString as renderQrCode } from "qrcode";
import { zhihuOrigin } from "../browser/page.js";

const jsQR: typeof import("jsqr").default = createRequire(import.meta.url)("jsqr");

export function createQrCodeDisplay(write: (message: string) => void): (page: Page) => Promise<void> {
  const started = performance.now();
  let lastPayload: Buffer | undefined;
  return async page => {
    const decoded = await readQrCode(page);
    if (!decoded) {
      if (!lastPayload && performance.now() - started >= 20_000) {
        throw new Error("知乎登录页未提供可读取的二维码。请重试，或运行 npm run login 使用浏览器窗口登录。");
      }
      return;
    }

    const payload = Buffer.from(decoded.binaryData);
    if (lastPayload?.equals(payload)) return;
    const code = await renderQrCode([{ data: payload, mode: "byte" }], { type: "utf8", margin: 4 });
    write(`请用知乎 App 扫码并在手机上确认。\n\u001b[30;107m${code}\u001b[0m`);
    lastPayload = payload;
  };
}

async function readQrCode(page: Page) {
  const url = page.url();
  if (new URL(url).origin !== zhihuOrigin) return undefined;
  const canvas = page.locator("canvas.Qrcode-qrcode");
  try {
    if (!await canvas.isVisible()) return undefined;
    const screenshot = await canvas.screenshot({ timeout: 1_500 });
    const { data, width, height } = PNG.sync.read(screenshot);
    return jsQR(new Uint8ClampedArray(data), width, height);
  } catch (error) {
    if (error instanceof errors.TimeoutError || page.url() !== url || page.isClosed()) return undefined;
    throw error;
  }
}
