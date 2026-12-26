import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { toBuffer } from "qrcode";
import { createQrImageOutput, writeTerminalQrCode } from "../dist/app/qr-output.js";

const run = promisify(execFile);
const entrypoint = fileURLToPath(new URL("../dist/index.js", import.meta.url));

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-cli-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, "config.json");
  return {
    config,
    run: (...args) => run(process.execPath, [entrypoint, ...args], {
      env: { ...process.env, ZHIHU_CONFIG: config, ZHIHU_PROFILE: directory },
      timeout: 10_000,
    }),
  };
}

test("the unified CLI prints help without reading configuration", async t => {
  const cli = await fixture(t);
  for (const args of [[], ["--help"]]) {
    const result = await cli.run(...args);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /serve \[--transport http\|stdio\]/);
    assert.match(result.stdout, /login --qr image \[--output-dir/);
    assert.match(result.stdout, /login-check/);
    assert.match(result.stdout, /manual-check/);
  }
});

test("the unified CLI rejects invalid commands before reading configuration", async t => {
  const cli = await fixture(t);
  const invalid = [
    ["unknown"], ["serve", "--transport", "ssh"], ["login"], ["login", "--browser", "--qr", "image"],
    ["login", "--qr", "terminal", "--output-dir", "temp"], ["login", "--qr", "image", "--output-dir"],
    ["login-check", "--browser"],
  ];
  for (const args of invalid) {
    await assert.rejects(cli.run(...args), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /用法/);
      assert.doesNotMatch(error.stderr, /无法读取配置文件/);
      return true;
    });
  }
});

test("login-check prints a JSON status on startup failure and manual-check reports a missing snapshot", async t => {
  const cli = await fixture(t);
  await assert.rejects(cli.run("login-check"), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stderr, "");
    assert.equal(JSON.parse(error.stdout).status, "unknown");
    return true;
  });
  await writeFile(cli.config, "{}");
  await assert.rejects(cli.run("manual-check"), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, /找不到登录快照/);
    return true;
  });
});

test("CLI QR output renders PNGs in the terminal and replaces and cleans up the image file", async t => {
  const directory = await mkdtemp(join(tmpdir(), "zhihu-qr-output-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = t.mock.method(console, "log", () => {});
  const options = { margin: 4, scale: 8 };
  const first = await toBuffer("fixture-first", options);
  const next = await toBuffer("fixture-next", options);
  writeTerminalQrCode(first);
  assert.match(log.mock.calls[0].arguments[0], /[█▀▄]/);
  assert.doesNotMatch(log.mock.calls[0].arguments[0], /fixture-first/);

  const output = await createQrImageOutput(directory);
  try {
    await output.write(first);
    const path = log.mock.calls[1].arguments[0].replace(/^QR_CODE_PATH=/, "");
    assert.deepEqual(await readFile(path), first);
    await output.write(next);
    assert.equal(log.mock.calls[2].arguments[0], `QR_CODE_PATH=${path}`);
    assert.deepEqual(await readFile(path), next);
  } finally {
    await output.close();
  }
  assert.deepEqual(await readdir(directory), []);
});
