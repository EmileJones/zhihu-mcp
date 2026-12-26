import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

async function startHttp(t, apiKey) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));

  const directory = await mkdtemp(join(tmpdir(), "zhihu-http-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, "config.json");
  await writeFile(config, "{}");
  const env = {
    ...process.env,
    ZHIHU_CONFIG: config,
    ZHIHU_TRANSPORT: "stdio",
    ZHIHU_HTTP_HOST: "127.0.0.1",
    ZHIHU_HTTP_PORT: String(port),
    ZHIHU_HEADED: "0",
    ZHIHU_PROFILE: directory,
  };
  delete env.ZHIHU_API_KEY;
  if (apiKey !== undefined) env.ZHIHU_API_KEY = apiKey;
  const child = spawn(process.execPath, [
    fileURLToPath(new URL("../dist/index.js", import.meta.url)), "serve", "--transport", "http",
  ], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(child, "close");
  t.after(async () => {
    child.kill("SIGTERM");
    const forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try {
      await exited;
    } finally {
      clearTimeout(forceKill);
    }
  });
  let stderr = "";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`HTTP server startup timed out\n${stderr}`)), 15_000);
    child.stderr.setEncoding("utf8").on("data", chunk => {
      stderr += chunk;
      if (stderr.includes(`HTTP listening on 127.0.0.1:${port}/mcp\n`)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    void exited.then(([code]) => {
      clearTimeout(timeout);
      reject(new Error(`HTTP server exited with code ${code}\n${stderr}`));
    }, error => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return (method, params, authorization) => {
    const headers = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-03-26",
    };
    if (authorization !== undefined) headers.authorization = authorization;
    return fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(5_000),
    });
  };
}

const initialize = {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "http-test", version: "1" },
};

test("HTTP MCP works without credentials when API key authentication is disabled", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
}, async t => {
  const request = await startHttp(t);
  const response = await request("initialize", initialize);
  assert.equal(response.status, 200);
  assert.ok((await response.json()).result.serverInfo);
});

test("HTTP MCP requires a valid Bearer credential on every request when enabled", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
}, async t => {
  const request = await startHttp(t, "test-key");
  const unauthorized = [
    await request("initialize", initialize),
    await request("initialize", initialize, "Bearer wrong-key"),
    await request("initialize", initialize, "Basic test-key"),
    await request("tools/list", {}),
    await request("tools/call", { name: "zhihu_get_answer", arguments: {} }),
  ];
  for (const response of unauthorized) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), 'Bearer realm="zhihu-mcp"');
  }

  const initialized = await request("initialize", initialize, "Bearer test-key");
  assert.equal(initialized.status, 200);
  assert.ok((await initialized.json()).result.serverInfo);
  const listed = await request("tools/list", {}, "bearer test-key");
  assert.equal(listed.status, 200);
  assert.ok((await listed.json()).result.tools.some(tool => tool.name === "zhihu_get_answer"));
  const called = await request("tools/call", { name: "zhihu_get_answer", arguments: {} }, "Bearer test-key");
  assert.equal(called.status, 200);
  assert.equal((await called.json()).result.isError, true);
});
