import { getConfig } from "../config/index.js";
import { runLogin } from "./session.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--ui" && args[0] !== "--qrcode")) {
    console.error("用法：node dist/login/index.js [--ui | --qrcode]");
    process.exitCode = 1;
    return;
  }
  const config = getConfig();
  await runLogin(args[0] === "--qrcode" ? "qrcode" : "ui", config);
}

main().catch((error: unknown) => {
  console.error(`zhihu-login: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
