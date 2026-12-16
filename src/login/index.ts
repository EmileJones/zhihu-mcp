import { getConfig } from "../config/index.js";
import { runLogin } from "./session.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [mode, option, outputDir] = args;
  const image = mode === "--qrcode-image";
  const validImageOptions = args.length === 1 || (args.length === 3 && option === "--output-dir"
    && Boolean(outputDir?.trim()) && !outputDir.startsWith("--"));
  if (image ? !validImageOptions : args.length > 1 || (mode !== undefined && mode !== "--ui" && mode !== "--qrcode")) {
    console.error("用法：node dist/login/index.js [--ui | --qrcode | --qrcode-image [--output-dir <目录>]]");
    process.exitCode = 1;
    return;
  }
  const config = getConfig();
  await runLogin(image ? "qrcode-image" : mode === "--qrcode" ? "qrcode" : "ui", config, outputDir);
}

main().catch((error: unknown) => {
  console.error(`zhihu-login: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
