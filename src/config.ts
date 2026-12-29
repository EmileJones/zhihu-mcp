import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ZhihuClientOptions } from "./zhihu/index.js";

export interface AppConfig {
  readonly server: {
    readonly transport: "http" | "stdio";
    readonly host: string;
    readonly port: number;
    readonly apiKey?: string;
  };
  readonly browser: {
    readonly profileDir: string;
    readonly storageStatePath: string;
    readonly headed: boolean;
    readonly responseTimeoutMs: number;
  };
  readonly login: {
    readonly timeoutMs: number;
  };
  readonly tools: {
    readonly getAnswer: {
      readonly commentLimit: number;
    };
  };
  readonly pageCache: {
    readonly idleTtlMs: number;
    readonly maxPages: number;
    readonly taskTimeoutSeconds: number;
  };
  readonly resultCache?: ZhihuClientOptions["resultCache"];
}

const defaultProfileDir = fileURLToPath(new URL("../.zhihu-profile", import.meta.url));
const defaultConfigPath = fileURLToPath(new URL("../config.json", import.meta.url));
export const DEFAULT_ANSWER_COMMENT_LIMIT = 5;

const maxPagesSchema = z.number().int().positive();
const cacheSizeSchema = z.number().int().positive();
const timerDurationSchema = z.number().int().positive().max(2_147_483_647);
const taskTimeoutSecondsSchema = z.number().min(0.001).max(2_147_483.647);
const portSchema = z.number().int().min(1).max(65535);
const transportSchema = z.enum(["http", "stdio"]);
const apiKeySchema = z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/, "must be a non-empty Bearer token");
const fileConfigSchema = z.strictObject({
  server: z.strictObject({
    transport: transportSchema.optional(),
    host: z.string().trim().min(1).optional(),
    port: portSchema.optional(),
    apiKey: apiKeySchema.optional(),
  }).optional(),
  browser: z.strictObject({
    headed: z.boolean().optional(),
    profileDir: z.string().trim().min(1).optional(),
  }).optional(),
  login: z.strictObject({
    timeoutMs: timerDurationSchema.optional(),
  }).optional(),
  tools: z.strictObject({
    getAnswer: z.strictObject({
      commentLimit: z.number().int().min(1).max(50).optional(),
    }).optional(),
  }).optional(),
  pageCache: z.strictObject({
    maxPages: maxPagesSchema.optional(),
    idleTtlMs: timerDurationSchema.optional(),
    taskTimeoutSeconds: taskTimeoutSecondsSchema.optional(),
  }).optional(),
  resultCache: z.strictObject({
    maxBytes: cacheSizeSchema.optional(),
    ttlMs: timerDurationSchema.optional(),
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

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const path = env.ZHIHU_CONFIG ? resolve(env.ZHIHU_CONFIG) : defaultConfigPath;
  const file = readConfigFile(path, !env.ZHIHU_CONFIG);
  const pageIdleTtlMs = Number(env.ZHIHU_PAGE_IDLE_TTL_MS ?? file.pageCache?.idleTtlMs ?? 120_000);
  if (!timerDurationSchema.safeParse(pageIdleTtlMs).success) {
    throw new Error("ZHIHU_PAGE_IDLE_TTL_MS must be a positive timer duration");
  }
  const maxPages = Number(env.ZHIHU_MAX_PAGES ?? file.pageCache?.maxPages ?? 8);
  if (!maxPagesSchema.safeParse(maxPages).success) {
    throw new Error("ZHIHU_MAX_PAGES must be a positive integer");
  }
  const taskTimeoutSeconds = Number(env.ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS ?? file.pageCache?.taskTimeoutSeconds ?? 60);
  if (!taskTimeoutSecondsSchema.safeParse(taskTimeoutSeconds).success) {
    throw new Error("ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS must be between 0.001 and 2147483.647 seconds");
  }
  const cacheMaxBytes = env.ZHIHU_RESULT_CACHE_MAX_BYTES === undefined
    ? file.resultCache?.maxBytes : Number(env.ZHIHU_RESULT_CACHE_MAX_BYTES);
  if (cacheMaxBytes !== undefined && !cacheSizeSchema.safeParse(cacheMaxBytes).success) {
    throw new Error("ZHIHU_RESULT_CACHE_MAX_BYTES must be a positive safe integer");
  }
  const cacheTtlMs = env.ZHIHU_RESULT_CACHE_TTL_MS === undefined
    ? file.resultCache?.ttlMs : Number(env.ZHIHU_RESULT_CACHE_TTL_MS);
  if (cacheTtlMs !== undefined && !timerDurationSchema.safeParse(cacheTtlMs).success) {
    throw new Error("ZHIHU_RESULT_CACHE_TTL_MS must be a positive timer duration");
  }
  const configuredProfile = file.browser?.profileDir;
  const profileDir = env.ZHIHU_PROFILE ? resolve(env.ZHIHU_PROFILE)
    : configuredProfile ? resolve(dirname(path), configuredProfile) : defaultProfileDir;
  const port = Number(env.ZHIHU_HTTP_PORT ?? file.server?.port ?? 3000);
  if (!portSchema.safeParse(port).success) {
    throw new Error("ZHIHU_HTTP_PORT must be an integer between 1 and 65535");
  }
  const transport = transportSchema.safeParse(env.ZHIHU_TRANSPORT ?? file.server?.transport ?? "http");
  if (!transport.success) {
    throw new Error('ZHIHU_TRANSPORT must be "http" or "stdio"');
  }
  const apiKey = env.ZHIHU_API_KEY ?? file.server?.apiKey;
  if (apiKey !== undefined && !apiKeySchema.safeParse(apiKey).success) {
    throw new Error("ZHIHU_API_KEY must be a non-empty Bearer token");
  }
  const loginTimeoutMs = Number(env.ZHIHU_LOGIN_TIMEOUT_MS ?? file.login?.timeoutMs ?? 60_000);
  if (!timerDurationSchema.safeParse(loginTimeoutMs).success) {
    throw new Error("ZHIHU_LOGIN_TIMEOUT_MS must be an integer between 1 and 2147483647");
  }
  return Object.freeze({
    server: Object.freeze({
      transport: transport.data,
      host: env.ZHIHU_HTTP_HOST ?? file.server?.host ?? "127.0.0.1",
      port,
      ...(apiKey === undefined ? {} : { apiKey }),
    }),
    browser: Object.freeze({
      profileDir,
      storageStatePath: join(profileDir, "storage-state.json"),
      headed: env.ZHIHU_HEADED === undefined ? file.browser?.headed ?? false : env.ZHIHU_HEADED === "1",
      responseTimeoutMs: 8_000,
    }),
    login: Object.freeze({ timeoutMs: loginTimeoutMs }),
    tools: Object.freeze({
      getAnswer: Object.freeze({ commentLimit: file.tools?.getAnswer?.commentLimit ?? DEFAULT_ANSWER_COMMENT_LIMIT }),
    }),
    pageCache: Object.freeze({ idleTtlMs: pageIdleTtlMs, maxPages, taskTimeoutSeconds }),
    ...(cacheMaxBytes === undefined && cacheTtlMs === undefined ? {} : {
      resultCache: Object.freeze({
        ...(cacheMaxBytes === undefined ? {} : { maxBytes: cacheMaxBytes }),
        ...(cacheTtlMs === undefined ? {} : { ttlMs: cacheTtlMs }),
      }),
    }),
  });
}

let config: AppConfig | undefined;

export function getConfig(): AppConfig {
  return config ??= loadConfig(process.env);
}
