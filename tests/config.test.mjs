import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readConfig } from "../dist/config.js";

test("a partial configuration uses defaults and accepts environment overrides", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  await writeFile(path, JSON.stringify({ browser: { profileDir: "profile" }, pageCache: { idleTtlMs: 60_000 } }));
  const env = { ZHIHU_CONFIG: path };
  assert.deepEqual(readConfig(env), {
    loginTimeoutMs: 60_000,
    server: { transport: "http", host: "127.0.0.1", port: 3000 },
    storageStatePath: join(directory, "profile", "storage-state.json"),
    headed: false,
    pageIdleTtlMs: 60_000,
    maxPages: 20,
    responseTimeoutMs: 8_000,
  });
  assert.equal(readConfig({ ...env, ZHIHU_PAGE_IDLE_TTL_MS: "120000" }).pageIdleTtlMs, 120_000);
  await writeFile(path, JSON.stringify({
    server: { transport: "stdio", host: "0.0.0.0", port: 3001 },
    login: { timeoutMs: 90_000 },
  }));
  const config = readConfig({ ...env, ZHIHU_HTTP_PORT: "3002" });
  assert.equal(config.loginTimeoutMs, 90_000);
  assert.deepEqual(config.server,
    { transport: "stdio", host: "0.0.0.0", port: 3002 });
});

test("invalid and missing explicitly selected configuration files fail with context", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { ZHIHU_CONFIG: path };
  assert.throws(() => readConfig(env), /无法读取配置文件.*config\.json/);
  await writeFile(path, "{");
  assert.throws(() => readConfig(env), /合法的 JSON/);
  await writeFile(path, JSON.stringify({ pageCache: { idleTtlMs: 0 } }));
  assert.throws(() => readConfig(env), /pageCache\.idleTtlMs/);
  await writeFile(path, JSON.stringify({ pageCache: { maxPage: 5 } }));
  assert.throws(() => readConfig(env), /maxPage/);
  await writeFile(path, JSON.stringify({ server: { transport: "ssh" } }));
  assert.throws(() => readConfig(env), /server\.transport/);
  for (const timeoutMs of [0, -1, 1.5, "60000", 2_147_483_648]) {
    await writeFile(path, JSON.stringify({ login: { timeoutMs } }));
    assert.throws(() => readConfig(env), /login\.timeoutMs/);
  }
});
