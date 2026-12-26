import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";

export function writeTerminalQrCode(image: Buffer): void {
  const { data, width, height } = PNG.sync.read(image);
  const dark = (column: number, row: number) => {
    const pixel = (row * width + column) * 4;
    return data[pixel + 3] > 127 && data[pixel] + data[pixel + 1] + data[pixel + 2] < 384;
  };
  for (let row = 0; row < height; row++) {
    for (let start = 0; start < width; start++) {
      if (!dark(start, row)) continue;
      let end = start + 1;
      while (end < width && dark(end, row)) end++;
      // The top-left finder pattern starts with seven dark modules.
      const scale = (end - start) / 7;
      if (!Number.isInteger(scale) || width !== height || width % scale !== 0) {
        throw new Error("无法将知乎二维码显示在终端。");
      }
      const sample = Math.floor(scale / 2);
      const lines: string[] = [];
      for (let y = sample; y < height; y += 2 * scale) {
        let line = "";
        for (let x = sample; x < width; x += scale) {
          const top = dark(x, y);
          const bottom = y + scale < height && dark(x, y + scale);
          line += top ? (bottom ? "█" : "▀") : (bottom ? "▄" : " ");
        }
        lines.push(line);
      }
      console.log(`请用知乎 App 扫码并在手机上确认。\n\u001b[30;107m${lines.join("\n")}\u001b[0m`);
      return;
    }
  }
  throw new Error("无法将知乎二维码显示在终端。");
}

export async function createQrImageOutput(outputDir = tmpdir()) {
  const directory = await mkdtemp(resolve(outputDir, "zhihu-login-"));
  const path = join(directory, "qrcode.png");
  const temporaryPath = join(directory, "qrcode.tmp");
  return {
    async write(image: Buffer): Promise<void> {
      await writeFile(temporaryPath, image, { mode: 0o600, flag: "wx" });
      await rename(temporaryPath, path);
      console.log(`QR_CODE_PATH=${path}`);
    },
    close: () => rm(directory, { recursive: true, force: true }),
  };
}
