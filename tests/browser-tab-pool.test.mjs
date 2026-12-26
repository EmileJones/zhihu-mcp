import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { DefaultBrowserTabPool } from "../dist/zhihu/impl/tab-pool/impl/default-browser-tab-pool.js";

function trackedBrowser({ beforeCreate, beforeClose } = {}) {
  const pages = new Map();
  const events = [];
  let nextId = 0;
  return {
    events,
    async createPage(onClose) {
      const id = ++nextId;
      events.push(`open:${id}`);
      await beforeCreate?.(id);
      pages.set(String(id), onClose);
      return String(id);
    },
    async closePage(id) {
      events.push(`closing:${id}`);
      await beforeClose?.(id);
      const onClose = pages.get(id);
      pages.delete(id);
      events.push(`closed:${id}`);
      onClose();
    },
  };
}

const deadline = () => performance.now() + 2_000;
const config = { maxPages: 1, idleTtlMs: 120_000 };

test("the pool closes the idle tab before creating one under a different key", async () => {
  const closing = Promise.withResolvers();
  const allowClose = Promise.withResolvers();
  const browser = trackedBrowser({
    async beforeClose(id) {
      if (id !== "1") return;
      closing.resolve();
      await allowClose.promise;
    },
  });
  const pool = new DefaultBrowserTabPool(browser, config);
  try {
    const first = await pool.acquire("first", deadline());
    await pool.release(first);
    const pending = pool.acquire("second", deadline());
    await closing.promise;
    assert.deepEqual(browser.events, ["open:1", "closing:1"]);

    allowClose.resolve();
    const second = await pending;
    assert.notEqual(second, first);
    assert.deepEqual(browser.events, ["open:1", "closing:1", "closed:1", "open:2"]);
  } finally {
    allowClose.resolve();
    await pool.close();
  }
});

test("releasing a closed tab does not return a replacement with the same key", async () => {
  const browser = trackedBrowser();
  const pool = new DefaultBrowserTabPool(browser, config);
  try {
    const first = await pool.acquire("answer", deadline());
    await first.close();
    const replacement = await pool.acquire("answer", deadline());
    const queued = pool.acquire("answer", deadline());
    let acquired = false;
    void queued.then(() => { acquired = true; });

    await pool.release(first);
    await setImmediate();
    assert.equal(acquired, false);

    await pool.release(replacement);
    assert.equal(await queued, replacement);
    assert.deepEqual(browser.events, ["open:1", "closing:1", "closed:1", "open:2"]);
  } finally {
    await pool.close();
  }
});

test("the pool keeps an opening tab in capacity until it closes after acquisition times out", async () => {
  const opening = Promise.withResolvers();
  const browser = trackedBrowser({
    async beforeCreate(id) {
      if (id === 1) await opening.promise;
    },
  });
  const pool = new DefaultBrowserTabPool(browser, config);
  try {
    const expired = pool.acquire("slow", performance.now() + 30);
    const next = pool.acquire("next", deadline());
    await assert.rejects(expired, { code: "request_timeout" });
    assert.deepEqual(browser.events, ["open:1"]);

    opening.resolve();
    const tab = await next;
    assert.equal(tab.status, "open");
    assert.deepEqual(browser.events, ["open:1", "closing:1", "closed:1", "open:2"]);
  } finally {
    opening.resolve();
    await pool.close();
  }
});
