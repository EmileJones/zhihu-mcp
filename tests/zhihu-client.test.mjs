import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStatus } from "../dist/zhihu/impl/utils/browser-page.js";
import { CommentPanelState } from "../dist/zhihu/impl/comment-panel-state.js";
import { PaginatedResults, fillPage, pageStop } from "../dist/zhihu/impl/utils/pagination.js";
import { htmlToText, parseJson, parseRichText } from "../dist/zhihu/impl/utils/parse.js";

test("parsing preserves unsafe integer IDs and text layout", async () => {
  const raw = await readFile(new URL("./fixtures/precision.json", import.meta.url), "utf8");
  const question = parseJson(raw).initialState.entities.questions["2099463451399796522"];
  assert.equal(question.id, "2099463451399796522");
  assert.equal(htmlToText(question.detail), "First\n\n  code\n  block");
});

test("image numbering skips noscript fallbacks and restarts for each conversion", () => {
  const html = '<p><noscript><img alt="Fallback"></noscript><img alt=" Chart "> <span><img alt=" "></span></p>';
  assert.equal(htmlToText(html), "[图片1：Chart] [图片2]");
  assert.equal(htmlToText("<img>"), "[图片1]");
  const source = '<noscript><img src="https://picx.zhimg.com/fallback.png"></noscript>' +
    '<img data-original="https://picx.zhimg.com/original.png" src="https://picx.zhimg.com/thumb.png">' +
    '<img data-original="https://zhimg.com.example.org/foreign.png" data-actualsrc="//picx.zhimg.com/actual.png">' +
    '<img src="data:image/png;base64,AAA">';
  assert.deepEqual(parseRichText(source), {
    text: "[图片1][图片2][图片3]",
    images: [
      { index: 1, url: "https://picx.zhimg.com/original.png" },
      { index: 2, url: "https://picx.zhimg.com/actual.png" },
      { index: 3, url: null },
    ],
  });
});

test("cached ranges are sliced after deduplication and never jump to a deep offset", async () => {
  const collection = new PaginatedResults(item => item.id);
  collection.append(Array.from({ length: 26 }, (_, index) => ({ id: String(index + 1) })));
  let loads = 0;
  const load = async () => {
    loads++;
    return collection.append(["26", "27", "28", "29", "30"].map(id => ({ id })));
  };
  const query = { offset: 20, limit: 10 };
  const page = await fillPage(collection, query, load, pageStop);
  assert.deepEqual(page.items.map(item => item.id), Array.from({ length: 10 }, (_, index) => String(index + 21)));
  assert.equal(loads, 1);
  assert.deepEqual(await fillPage(collection, query, load, pageStop), page);
  assert.equal((await fillPage(collection, { offset: 200, limit: 10 }, load, pageStop)).page.stopReason, "offset_not_loaded");
  assert.equal(loads, 1);
});

test("one request fills its range across four batches and caches the overfetch", async () => {
  const answers = Array.from({ length: 30 }, (_, index) => ({ id: String(index + 1) }));
  const collection = new PaginatedResults(item => item.id);
  collection.append(answers.slice(0, 5));
  const batches = [answers.slice(5, 10), answers.slice(10, 15), answers.slice(15, 19), answers.slice(19)];
  const load = async () => collection.append(batches.shift() ?? assert.fail("Unexpected extra batch"));
  const first = await fillPage(collection, { offset: 0, limit: 20 }, load, pageStop);
  assert.deepEqual(first.items, answers.slice(0, 20));
  assert.deepEqual(first.page, { offset: 0, limit: 20, cachedCount: 30, hasMore: true, stopReason: "limit" });
  const next = await fillPage(collection, { offset: 20, limit: 10 }, load, pageStop);
  assert.deepEqual(next.items, answers.slice(20));
});

test("403 returns the cached part and stops further requests in the call", async () => {
  const collection = new PaginatedResults(item => item.id);
  collection.append([{ id: "1" }, { id: "2" }]);
  let loads = 0;
  const result = await fillPage(collection, { offset: 1, limit: 10 }, async () => {
    loads++;
    checkStatus(403);
  }, pageStop);
  assert.equal(loads, 1);
  assert.deepEqual(result.items, [{ id: "2" }]);
  assert.equal(result.page.stopReason, "access_restricted");
});

test("comment results stay readable across panel transitions while only the active root list can advance", async () => {
  const panel = new CommentPanelState();
  const first = { offset: 0, limit: 1 };
  const next = { offset: 1, limit: 1 };
  const wide = { offset: 0, limit: 2 };
  const operations = [];
  let revision = 0;
  const actions = {
    revision: () => revision,
    isActive: () => true,
    async openRoots(sort) {
      operations.push(`open:${sort}`);
      revision++;
      const commentId = sort === "score" ? "1" : "2";
      return { items: [{ commentId, inlineReplies: [], repliesComplete: false }], end: false, offset: "0" };
    },
    async nextRoots() {
      assert.fail("An inactive root list cannot trigger a request");
    },
    async expandReplies({ commentId }) {
      operations.push(`expand:${commentId}`);
      return { items: [{ commentId: `${commentId}1` }], end: false };
    },
  };

  const score = await panel.readRoots("score", first, actions);
  const latest = await panel.readRoots("ts", first, actions);
  assert.deepEqual(score.items.map(item => item.commentId), ["1"]);
  assert.deepEqual(latest.items.map(item => item.commentId), ["2"]);
  assert.deepEqual(await panel.readRoots("score", first, actions), score);
  assert.equal((await panel.readRoots("score", next, actions)).page.stopReason, "continuation_unavailable");
  assert.deepEqual(operations, ["open:score", "open:ts"]);

  const replies = await panel.readReplies("2", wide, actions);
  assert.deepEqual(replies.items.map(item => item.commentId), ["21"]);
  assert.equal(replies.page.stopReason, "pagination_unsupported");
  assert.deepEqual(await panel.readRoots("ts", first, actions), latest);
  assert.equal((await panel.readRoots("ts", next, actions)).page.stopReason, "continuation_unavailable");
  assert.equal((await panel.readReplies("2", next, actions)).page.stopReason, "pagination_unsupported");
  assert.deepEqual(operations, ["open:score", "open:ts", "expand:2"]);

  revision++;
  assert.deepEqual(await panel.readReplies("2", wide, actions), replies);
  const recovered = await panel.readReplies("1", wide, actions);
  assert.deepEqual(recovered.items.map(item => item.commentId), ["11"]);
  assert.deepEqual(operations, ["open:score", "open:ts", "expand:2", "open:score", "expand:1"]);
});
