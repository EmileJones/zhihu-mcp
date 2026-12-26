import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryZhihuResultCache } from "../dist/zhihu/impl/result-cache/index.js";

function questionDetail(title) {
  return {
    questionId: "1",
    url: "https://www.zhihu.com/question/1",
    title,
    detailText: "",
    detailImages: [{ index: 1, url: null }],
    answerCount: 0,
  };
}

test("the result cache stores isolated snapshots and expires entries from the last write", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const cache = new MemoryZhihuResultCache({ ttlMs: 1_000 });
  t.after(() => cache.close());

  const source = questionDetail("原始标题");
  cache.set("question", "1", source);
  source.title = "不应进入缓存";
  now = 999;
  const firstRead = cache.get("question", "1");
  assert.deepEqual(firstRead, questionDetail("原始标题"));
  firstRead.detailImages[0].index = 9;
  assert.equal(cache.get("question", "1").detailImages[0].index, 1);
  now = 1_000;
  assert.equal(cache.get("question", "1"), undefined);
});

test("the cache evicts the least recently used entry when UTF-8 payloads fill its budget", t => {
  const detail = questionDetail("知乎");
  const bytes = Buffer.byteLength(JSON.stringify(detail));
  const cache = new MemoryZhihuResultCache({ maxBytes: bytes * 3 - 1 });
  t.after(() => cache.close());

  cache.set("question", "first", detail);
  cache.set("question", "second", detail);
  assert.deepEqual(cache.get("question", "first"), detail);
  cache.set("question", "third", detail);
  assert.equal(cache.get("question", "second"), undefined);
  assert.deepEqual(cache.get("question", "first"), detail);
  assert.deepEqual(cache.get("question", "third"), detail);

  cache.set("question", "third", questionDetail("超限".repeat(bytes)));
  assert.deepEqual(cache.get("question", "first"), detail);
  assert.equal(cache.get("question", "third"), undefined);
});

test("expired entries yield budget before active entries, and closing clears the cache", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const detail = questionDetail("测试");
  const bytes = Buffer.byteLength(JSON.stringify(detail));
  const cache = new MemoryZhihuResultCache({ maxBytes: bytes * 2, ttlMs: 1_000 });
  t.after(() => cache.close());

  cache.set("question", "expires", detail);
  now = 1;
  cache.set("question", "fresh", detail);
  assert.deepEqual(cache.get("question", "expires"), detail);
  now = 1_000;
  cache.set("question", "new", detail);
  assert.equal(cache.get("question", "expires"), undefined);
  assert.deepEqual(cache.get("question", "fresh"), detail);
  assert.deepEqual(cache.get("question", "new"), detail);

  cache.delete("question", "fresh");
  assert.equal(cache.get("question", "fresh"), undefined);
  cache.close();
  cache.set("question", "closed", detail);
  assert.equal(cache.get("question", "new"), undefined);
  assert.equal(cache.get("question", "closed"), undefined);
});
