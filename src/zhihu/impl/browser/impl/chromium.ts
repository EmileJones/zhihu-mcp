import { existsSync } from "node:fs";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { chromium } from "playwright-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import { BrowserError } from "./error.js";

chromium.use(StealthPlugin());

function chromiumEnv(headed: boolean): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform !== "linux") return env;
  const multiarch = { x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu" };
  if (process.arch === "x64" || process.arch === "arm64") {
    const localLibs = fileURLToPath(new URL(`../../../../../.chromium-libs/usr/lib/${multiarch[process.arch]}/`, import.meta.url));
    if (existsSync(localLibs)) {
      env.LD_LIBRARY_PATH = [localLibs, env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
    }
  }
  if (headed && !env.DISPLAY && !env.WAYLAND_DISPLAY && existsSync("/mnt/wslg") && existsSync("/tmp/.X11-unix/X0")) {
    env.DISPLAY = ":0";
  }
  return env;
}

export async function launchChromium(headed: boolean): Promise<Browser> {
  try {
    return await chromium.launch({
      channel: "chromium",
      headless: !headed,
      env: chromiumEnv(headed),
    });
  } catch (error) {
    const details = error instanceof Error ? error.message : "";
    const missing = /error while loading shared libraries:\s*([^:\s]+)/.exec(details);
    if (missing) {
      throw new BrowserError("browser_unavailable",
        `Chromium is missing ${missing[1]}. Run npx playwright install-deps chromium or see the README for a no-sudo setup.`);
    }
    if (/Missing X server|DISPLAY|headed browser without having a XServer/i.test(details)) {
      throw new BrowserError("browser_unavailable", "A graphical desktop is required for this browser window.");
    }
    if (/Executable doesn't exist/i.test(details)) {
      throw new BrowserError("browser_unavailable", "Chromium is missing. Run npx playwright install chromium.");
    }
    throw error;
  }
}
