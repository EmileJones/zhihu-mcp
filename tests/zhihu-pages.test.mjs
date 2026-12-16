import assert from "node:assert/strict";
import { test } from "node:test";
import { ZhihuError } from "../dist/browser/page.js";
import { loadConfig } from "../dist/config/load.js";
import { BrowserZhihuClient } from "../dist/zhihu/browser-client.js";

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
    async createPage(onClose) {
      const id = String(++nextId);
      await beforeCreate?.(id);
      pages.set(id, onClose);
      peak = Math.max(peak, pages.size);
      return id;
    },
    async withPage(id, task) {
      assert.ok(pages.has(id));
      return task({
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

test("the client reuses cached pages and evicts the least recently used idle page", async () => {
  const browser = fakeBrowser();
  const client = new BrowserZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "2" }));
  try {
    await client.searchQuestions({ keyword: "python" });
    await client.listAnswers({ questionId: "123" });
    await client.searchQuestions({ keyword: "python" });
    await client.listComments({ questionId: "123", answerId: "456" });
    assert.deepEqual(browser.visited, ["1", "2", "1", "3"]);
    assert.deepEqual(browser.closed, ["2"]);
    assert.equal(browser.peak, 2);
    const missing = await client.listAnswers({ questionId: "123", offset: 1 });
    assert.equal(missing.page.stopReason, "offset_not_loaded");
    assert.deepEqual(browser.visited, ["1", "2", "1", "3"]);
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
  const client = new BrowserZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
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
  const client = new BrowserZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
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
  const client = new BrowserZhihuClient(browser, loadConfig({ ZHIHU_MAX_PAGES: "1" }));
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
