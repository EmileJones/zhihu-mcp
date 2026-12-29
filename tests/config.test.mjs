import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getConfig, loadConfig } from "../dist/config.js";

test("a partial configuration uses defaults and accepts environment overrides", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  await writeFile(path, JSON.stringify({ browser: { profileDir: "profile" }, pageCache: { idleTtlMs: 60_000 } }));
  const env = { ZHIHU_CONFIG: path };
  assert.deepEqual(loadConfig(env), {
    server: { transport: "http", host: "127.0.0.1", port: 3000 },
    browser: {
      profileDir: join(directory, "profile"),
      storageStatePath: join(directory, "profile", "storage-state.json"),
      headed: false,
      responseTimeoutMs: 8_000,
    },
    login: { timeoutMs: 60_000 },
    tools: { getAnswer: { commentLimit: 5 } },
    pageCache: { idleTtlMs: 60_000, maxPages: 8, taskTimeoutSeconds: 60 },
  });
  assert.equal(loadConfig({ ...env, ZHIHU_PAGE_IDLE_TTL_MS: "120000" }).pageCache.idleTtlMs, 120_000);
  await writeFile(path, JSON.stringify({
    server: { transport: "stdio", host: "0.0.0.0", port: 3001 },
    login: { timeoutMs: 90_000 },
    tools: { getAnswer: { commentLimit: 3 } },
    pageCache: { maxPages: 12, taskTimeoutSeconds: 45 },
    resultCache: { maxBytes: 4_096, ttlMs: 30_000 },
  }));
  const config = loadConfig({ ...env, ZHIHU_HTTP_PORT: "3002" });
  assert.equal(config.login.timeoutMs, 90_000);
  assert.equal(config.tools.getAnswer.commentLimit, 3);
  assert.equal(config.pageCache.idleTtlMs, 120_000);
  assert.equal(config.pageCache.maxPages, 12);
  assert.equal(config.pageCache.taskTimeoutSeconds, 45);
  assert.deepEqual(config.resultCache, { maxBytes: 4_096, ttlMs: 30_000 });
  assert.deepEqual(loadConfig({ ...env, ZHIHU_RESULT_CACHE_MAX_BYTES: "8192",
    ZHIHU_RESULT_CACHE_TTL_MS: "5000" }).resultCache, { maxBytes: 8_192, ttlMs: 5_000 });
  assert.throws(() => loadConfig({ ...env, ZHIHU_RESULT_CACHE_MAX_BYTES: "0" }), /ZHIHU_RESULT_CACHE_MAX_BYTES/);
  assert.throws(() => loadConfig({ ...env, ZHIHU_RESULT_CACHE_TTL_MS: "0" }), /ZHIHU_RESULT_CACHE_TTL_MS/);
  assert.equal(loadConfig({ ...env, ZHIHU_MAX_PAGES: "4" }).pageCache.maxPages, 4);
  assert.equal(loadConfig({ ...env, ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "60" }).pageCache.taskTimeoutSeconds, 60);
  assert.throws(() => loadConfig({ ...env, ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "0" }), /ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS/);
  assert.deepEqual(config.server,
    { transport: "stdio", host: "0.0.0.0", port: 3002 });
  const overridden = loadConfig({ ...env, ZHIHU_TRANSPORT: "http", ZHIHU_LOGIN_TIMEOUT_MS: "30000" });
  assert.equal(overridden.server.transport, "http");
  assert.equal(overridden.login.timeoutMs, 30_000);
  assert.throws(() => loadConfig({ ...env, ZHIHU_TRANSPORT: "ssh" }), /ZHIHU_TRANSPORT/);
  assert.throws(() => loadConfig({ ...env, ZHIHU_LOGIN_TIMEOUT_MS: "0" }), /ZHIHU_LOGIN_TIMEOUT_MS/);
});

test("invalid and missing explicitly selected configuration files fail with context", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { ZHIHU_CONFIG: path };
  assert.throws(() => loadConfig(env), /无法读取配置文件.*config\.json/);
  await writeFile(path, "{");
  assert.throws(() => loadConfig(env), /合法的 JSON/);
  await writeFile(path, JSON.stringify({ pageCache: { idleTtlMs: 0 } }));
  assert.throws(() => loadConfig(env), /pageCache\.idleTtlMs/);
  await writeFile(path, JSON.stringify({ pageCache: { maxPage: 5 } }));
  assert.throws(() => loadConfig(env), /maxPage/);
  await writeFile(path, JSON.stringify({ server: { transport: "ssh" } }));
  assert.throws(() => loadConfig(env), /server\.transport/);
  for (const timeoutMs of [0, -1, 1.5, "60000", 2_147_483_648]) {
    await writeFile(path, JSON.stringify({ login: { timeoutMs } }));
    assert.throws(() => loadConfig(env), /login\.timeoutMs/);
  }
  for (const commentLimit of [0, 1.5, 51, "5"]) {
    await writeFile(path, JSON.stringify({ tools: { getAnswer: { commentLimit } } }));
    assert.throws(() => loadConfig(env), /tools\.getAnswer\.commentLimit/);
  }
});

test("the optional HTTP API key uses the environment before the configuration file", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { ZHIHU_CONFIG: path };
  await writeFile(path, "{}");
  assert.equal(loadConfig(env).server.apiKey, undefined);
  assert.equal(loadConfig({ ...env, ZHIHU_API_KEY: "env-key" }).server.apiKey, "env-key");
  await writeFile(path, JSON.stringify({ server: { apiKey: "file-key" } }));
  assert.equal(loadConfig(env).server.apiKey, "file-key");
  assert.equal(loadConfig({ ...env, ZHIHU_API_KEY: "env-key" }).server.apiKey, "env-key");
  const invalidKeys = ["", " ", "private key", "key\n"];
  for (const invalidKey of invalidKeys) {
    assert.throws(() => loadConfig({ ...env, ZHIHU_API_KEY: invalidKey }), /ZHIHU_API_KEY/);
  }
  for (const invalidKey of invalidKeys) {
    await writeFile(path, JSON.stringify({ server: { apiKey: invalidKey } }));
    assert.throws(() => loadConfig(env), /server\.apiKey/);
  }
});

test("the process reuses its frozen startup configuration", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  const previousPath = process.env.ZHIHU_CONFIG;
  const previousPort = process.env.ZHIHU_HTTP_PORT;
  t.after(async () => {
    if (previousPath === undefined) delete process.env.ZHIHU_CONFIG;
    else process.env.ZHIHU_CONFIG = previousPath;
    if (previousPort === undefined) delete process.env.ZHIHU_HTTP_PORT;
    else process.env.ZHIHU_HTTP_PORT = previousPort;
    await rm(directory, { recursive: true, force: true });
  });
  const path = join(directory, "config.json");
  await writeFile(path, "{}");
  process.env.ZHIHU_CONFIG = path;
  process.env.ZHIHU_HTTP_PORT = "3100";
  const config = getConfig();
  await rm(path);
  process.env.ZHIHU_HTTP_PORT = "3200";
  assert.strictEqual(getConfig(), config);
  assert.equal(config.server.port, 3100);
  assert.ok(Object.isFrozen(config));
  for (const section of Object.values(config)) assert.ok(Object.isFrozen(section));
});
