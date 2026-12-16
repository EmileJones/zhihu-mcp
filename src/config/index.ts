import { loadConfig } from "./load.js";
import type { AppConfig } from "./types.js";

let config: AppConfig | undefined;

export function getConfig(): AppConfig {
  return config ??= loadConfig(process.env);
}
