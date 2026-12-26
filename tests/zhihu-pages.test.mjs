import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ZhihuError } from "../dist/zhihu/error/index.js";
import { loadConfig } from "../dist/config.js";
import { PlaywrightZhihuClient } from "../dist/zhihu/impl/playwright-zhihu-client.js";
import { DefaultBrowserTabPool } from "../dist/zhihu/impl/tab-pool/impl/default-browser-tab-pool.js";
import { PlaywrightZhihuTab } from "../dist/zhihu/impl/pages/impl/playwright-zhihu-tab.js";

function fakeBrowser({ beforeCreate, beforeVisit } = {}) {
  const pages = new Map();
  const visited = [];
  const closed = [];
  let nextId = 0;
  let peak = 0;
  return {
    visited,
    closed,
    get peak() { return peak; },
    async createPage(onClose, options) {
      assert.equal(options?.blockMedia, true);
      const id = String(++nextId);
      await beforeCreate?.(id);
      pages.set(id, onClose);
      peak = Math.max(peak, pages.size);
      return id;
    },
    async withPage(id, task) {
      assert.ok(pages.has(id));
      return task({
        isClosed: () => false,
        on() {},
        off() {},
        async goto() {
          visited.push(id);
          await beforeVisit?.(id);
          throw new ZhihuError("stalled", "Fixture stops after opening the page");
        },
      }, { revision: 0 });
    },
    async closePage(id) {
      const onClose = pages.get(id);
      if (!pages.delete(id)) return;
      closed.push(id);
      onClose();
    },
  };
}

test("a tab rejects callbacks from replaced pages and actions interrupted by navigation", async () => {
  const page = { isClosed: () => false };
  const state = { revision: 0 };
  const tab = new PlaywrightZhihuTab({
    async createPage() { return "1"; },
    async withPage(_id, task) { return task(page, state); },
    async closePage() {},
  });
  assert.equal(tab.status, "new");
  await tab.open();
  assert.equal(tab.status, "open");
  await tab.execute(async () => {});
  const home = { kind: "home" };
  const answer = { kind: "answer" };
  await tab.navigate(home, async () => state.revision++);

  const commit = Promise.withResolvers();
  const navigation = tab.navigate(answer, async nativePage => {
    assert.equal(nativePage, page);
    await commit.promise;
    state.revision++;
  }, home);
  const staleRead = assert.rejects(tab.run(home, async () => assert.fail("stale callback ran")), {
    code: "browser_unavailable",
  });
  commit.resolve();
  await navigation;
  await staleRead;
  await assert.rejects(tab.navigate(home, async () => assert.fail("stale navigation ran"), home), {
    code: "browser_unavailable",
  });
  await assert.rejects(tab.run(answer, async () => state.revision++), { code: "browser_unavailable" });
  await tab.navigate(home, async () => state.revision++);
  assert.equal(await tab.run(home, async nativePage => nativePage === page), true);
  const closing = tab.close();
  assert.equal(tab.status, "closing");
  assert.equal(tab.close(), closing);
  await assert.rejects(tab.execute(async () => assert.fail("closing tab ran a task")), { code: "browser_unavailable" });
  await closing;
  assert.equal(tab.status, "closed");
  await assert.rejects(tab.open(), { code: "browser_unavailable" });
  await assert.rejects(tab.run(home, async () => assert.fail("closed tab ran a callback")), { code: "browser_unavailable" });
});

test("a browser-initiated close updates the tab and frees its pool slot", async () => {
  const browser = fakeBrowser();
  const pool = new DefaultBrowserTabPool(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }).pageCache);
  try {
    const first = await pool.acquire("first", performance.now() + 1_000);
    const id = await first.open();
    const next = pool.acquire("next", performance.now() + 1_000);
    await browser.closePage(id);
    assert.equal(first.status, "closed");
    assert.notEqual(await (await next).open(), id);
    assert.equal(browser.peak, 1);
  } finally {
    await pool.close();
  }
});

test("closing a tab during creation waits for the browser page and closes it once", async () => {
  const creation = Promise.withResolvers();
  const closed = [];
  const tab = new PlaywrightZhihuTab({
    createPage: () => creation.promise,
    async closePage(id) { closed.push(id); },
  });

  const opening = tab.open();
  assert.equal(tab.open(), opening);
  const closing = tab.close();
  assert.equal(tab.status, "closing");
  assert.equal(tab.close(), closing);
  creation.resolve("1");
  await Promise.all([opening, closing]);

  assert.equal(tab.status, "closed");
  assert.deepEqual(closed, ["1"]);
});

test("the client reuses cached pages and evicts the least recently used idle page", async () => {
  const browser = fakeBrowser();
  const client = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "2" }));
  try {
    await client.searchQuestions({ keyword: "python" });
    await client.listAnswers({ questionId: "123" });
    await client.searchQuestions({ keyword: "python" });
    await client.listComments({ questionId: "123", answerId: "456" });
    assert.deepEqual(browser.visited, ["1", "2", "1", "3"]);
    assert.deepEqual(browser.closed, ["2"]);
    assert.equal(browser.peak, 2);
    const missing = await client.listAnswers({ questionId: "123", offset: 1 });
    assert.equal(missing.page.stopReason, "stalled");
    assert.deepEqual(browser.visited, ["1", "2", "1", "3", "4"]);
  } finally {
    await client.close();
  }
});

test("the client queues new keys when busy and reserves only one page per key", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const browser = fakeBrowser({
    async beforeVisit(id) {
      if (id !== "1") return;
      started.resolve();
      await release.promise;
    },
  });
  const client = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
  const active = client.searchQuestions({ keyword: "python" });
  try {
    await started.promise;
    const sameKey = client.searchQuestions({ keyword: "python" });
    const first = client.listAnswers({ questionId: "123" });
    const second = client.listComments({ questionId: "123", answerId: "456" });
    assert.deepEqual(browser.closed, []);
    release.resolve();
    await Promise.all([active, sameKey, first, second]);
    assert.deepEqual(browser.visited, ["1", "1", "2", "3"]);
    assert.deepEqual(browser.closed, ["1", "2"]);
    assert.equal(browser.peak, 1);
  } finally {
    release.resolve();
    await client.close();
  }
});

test("the client frees the slot after a failed page creation", async () => {
  const browser = fakeBrowser({
    beforeCreate(id) {
      if (id === "1") throw new Error("Page creation failed");
    },
  });
  const client = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
  try {
    const failed = client.searchQuestions({ keyword: "python" });
    const queued = client.listAnswers({ questionId: "123" });
    await assert.rejects(failed, /Page creation failed/);
    assert.equal((await queued).page.stopReason, "stalled");
    assert.deepEqual(browser.visited, ["2"]);
  } finally {
    await client.close();
  }
});

test("closing the client rejects requests still waiting for a page", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const browser = fakeBrowser({
    async beforeVisit() {
      started.resolve();
      await release.promise;
    },
  });
  const client = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
  const active = client.searchQuestions({ keyword: "python" });
  try {
    await started.promise;
    const queued = client.listAnswers({ questionId: "123" });
    const rejected = assert.rejects(queued, { code: "browser_unavailable" });
    const closing = client.close();
    await rejected;
    release.resolve();
    await Promise.all([active, closing]);
    assert.deepEqual(browser.visited, ["1"]);
    assert.deepEqual(browser.closed, ["1"]);
  } finally {
    release.resolve();
    await client.close();
  }
});

test("expired page capacity requests are removed before the current lease is released", async () => {
  const browser = fakeBrowser();
  const cache = new DefaultBrowserTabPool(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }).pageCache);
  try {
    const active = await cache.acquire("active", performance.now() + 1_000);
    assert.equal(await active.open(), "1");
    const expired = cache.acquire("expired", performance.now() + 30);
    const next = cache.acquire("next", performance.now() + 1_000);
    await assert.rejects(expired, { code: "request_timeout" });
    assert.deepEqual(browser.closed, []);
    await cache.release(active);
    assert.equal(await (await next).open(), "2");
    assert.equal(active.status, "closed");
  } finally {
    await cache.close();
  }
});

test("the client passes only the remaining seconds to page execution after creation", async () => {
  const browser = fakeBrowser({ beforeCreate: () => delay(50) });
  let budget;
  const originalWithPage = browser.withPage;
  browser.withPage = function (id, task, timeoutSeconds) {
    budget = { timeoutSeconds, passedAt: performance.now() };
    return originalWithPage.call(this, id, task);
  };
  const config = loadConfig({ ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "60" });
  const client = new PlaywrightZhihuClient(browser, config);
  const start = performance.now();
  const task = client.searchQuestions({ keyword: "python" });
  const afterSubmission = performance.now();
  try {
    await task;
    assert.ok(budget.timeoutSeconds < 60);
    const deadlineMs = budget.passedAt + budget.timeoutSeconds * 1_000;
    assert.ok(deadlineMs >= start + 60_000);
    assert.ok(deadlineMs <= afterSubmission + 60_010);
  } finally {
    await client.close();
  }
});
