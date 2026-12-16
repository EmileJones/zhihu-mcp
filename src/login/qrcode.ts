import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { errors, type Page } from "playwright";
import { PNG } from "pngjs";
import { toBuffer, toString as renderQrCode } from "qrcode";
import { zhihuOrigin } from "../browser/page.js";

const jsQR: typeof import("jsqr").default = createRequire(import.meta.url)("jsqr");

export function createQrCodeDisplay(write: (message: string) => void): (page: Page) => Promise<void> {
  return watchQrCode(async payload => {
    const code = await renderQrCode([{ data: payload, mode: "byte" }], { type: "utf8", margin: 4 });
    write(`请用知乎 App 扫码并在手机上确认。\n\u001b[30;107m${code}\u001b[0m`);
  });
}

export async function createQrCodeImage(write: (message: string) => void, outputDir = tmpdir()) {
  const directory = await mkdtemp(resolve(outputDir, "zhihu-login-"));
  const path = join(directory, "qrcode.png");
  const temporaryPath = join(directory, "qrcode.tmp");
  return {
    onPending: watchQrCode(async payload => {
      const image = await toBuffer([{ data: payload, mode: "byte" }], { margin: 4, scale: 8 });
      await writeFile(temporaryPath, image, { mode: 0o600, flag: "wx" });
      await rename(temporaryPath, path);
      write(`QR_CODE_PATH=${path}`);
    }),
    close: () => rm(directory, { recursive: true, force: true }),
  };
}

function watchQrCode(publish: (payload: Buffer) => Promise<void>): (page: Page) => Promise<void> {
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
    await publish(payload);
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
