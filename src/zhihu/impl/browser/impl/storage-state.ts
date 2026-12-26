import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { BrowserContext } from "playwright";
import { BrowserError } from "./error.js";

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export async function loadStorageState(path?: string): Promise<StorageState | undefined> {
  if (!path) return undefined;
  try {
    const state = JSON.parse(await readFile(path, "utf8"));
    if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) {
      throw new Error("Invalid storage state");
    }
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new BrowserError("browser_unavailable", "Could not read the saved browser state. Run npm run cli -- login --browser.");
  }
}

export async function writeStorageState(path: string, state: StorageState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
