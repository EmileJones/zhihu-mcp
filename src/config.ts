import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const defaultProfileDir = fileURLToPath(new URL("../.zhihu-profile", import.meta.url));
const defaultConfigPath = fileURLToPath(new URL("../config.json", import.meta.url));

const maxPagesSchema = z.number().int().positive();
const idleTtlSchema = z.number().int().positive().max(2_147_483_647);
const fileConfigSchema = z.strictObject({
  browser: z.strictObject({
    headed: z.boolean().optional(),
    profileDir: z.string().trim().min(1).optional(),
  }).optional(),
  pageCache: z.strictObject({
    maxPages: maxPagesSchema.optional(),
    idleTtlMs: idleTtlSchema.optional(),
  }).optional(),
});

function readConfigFile(path: string, optional: boolean) {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`无法读取配置文件 ${path}：${(error as Error).message}`, { cause: error });
  }
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(`配置文件 ${path} 必须是合法的 JSON`, { cause: error });
  }
  const result = fileConfigSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map(issue => `${issue.path.join(".") || "(根对象)"}: ${issue.message}`);
    throw new Error(`配置文件 ${path} 无效：${issues.join("，")}`);
  }
  return result.data;
}

export interface ZhihuConfig {
  pageIdleTtlMs: number;
  maxPages: number;
  responseTimeoutMs: number;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const path = env.ZHIHU_CONFIG ? resolve(env.ZHIHU_CONFIG) : defaultConfigPath;
  const file = readConfigFile(path, !env.ZHIHU_CONFIG);
  const pageIdleTtlMs = Number(env.ZHIHU_PAGE_IDLE_TTL_MS ?? file.pageCache?.idleTtlMs ?? 300_000);
  if (!idleTtlSchema.safeParse(pageIdleTtlMs).success) {
    throw new Error("ZHIHU_PAGE_IDLE_TTL_MS must be a positive timer duration");
  }
  const maxPages = Number(env.ZHIHU_MAX_PAGES ?? file.pageCache?.maxPages ?? 20);
  if (!maxPagesSchema.safeParse(maxPages).success) {
    throw new Error("ZHIHU_MAX_PAGES must be a positive integer");
  }
  const configuredProfile = file.browser?.profileDir;
  const profileDir = env.ZHIHU_PROFILE ? resolve(env.ZHIHU_PROFILE)
    : configuredProfile ? resolve(dirname(path), configuredProfile) : defaultProfileDir;
  return {
    storageStatePath: join(profileDir, "storage-state.json"),
    headed: env.ZHIHU_HEADED === undefined ? file.browser?.headed ?? false : env.ZHIHU_HEADED === "1",
    pageIdleTtlMs,
    maxPages,
    responseTimeoutMs: 8_000,
  };
}
