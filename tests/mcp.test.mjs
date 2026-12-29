import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { ZhihuError } from "../dist/zhihu/error/index.js";
import { loadConfig } from "../dist/config.js";
import { createMcpServer, createZhihuTools, defineTool } from "../dist/mcp/index.js";
import { PlaywrightZhihuClient } from "../dist/zhihu/impl/playwright-zhihu-client.js";
import { createZhihuImageTool } from "../dist/mcp/impl/zhihu-tools.js";
import { downloadImage } from "../dist/zhihu/impl/utils/download-image.js";

test("MCP lists schemas, validates IDs and dispatches tools from different providers", async () => {
  const questionId = "2099463451399796522";
  const calls = [];
  const provider = createZhihuTools({
    async checkLogin() {
      return { status: "access_restricted", message: "无法判断是否登录过期。" };
    },
    async getQuestion(id) {
      calls.push(id);
      if (id === "403") throw new ZhihuError("access_restricted", "Zhihu returned HTTP 403");
      return { questionId: id, url: `https://www.zhihu.com/question/${id}`, title: "Sample", detailText: "",
        detailImages: [], answerCount: 0 };
    },
  });
  const extraProvider = {
    getTools: () => [defineTool({
      name: "other_status", description: "Test registration of another provider",
      inputSchema: z.object({}), outputSchema: z.object({ ok: z.boolean() }),
      execute: async () => ({ ok: true }),
    })],
  };
  const server = createMcpServer([provider, extraProvider]);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    const loginTool = tools.find(tool => tool.name === "zhihu_check_login");
    assert.deepEqual(loginTool.inputSchema.properties, {});
    const login = await client.callTool({ name: loginTool.name, arguments: {} });
    assert.equal(login.structuredContent.status, "access_restricted");
    assert.notEqual(login.isError, true);
    const imageTool = tools.find(tool => tool.name === "zhihu_view_image");
    assert.equal(imageTool.inputSchema.type, "object");
    assert.deepEqual(imageTool.inputSchema.oneOf.map(form => form.required), [
      ["url"],
      ["questionId", "answerId", "index"],
    ]);
    assert.equal(imageTool.outputSchema, undefined);
    for (const tool of tools.filter(tool => tool.name.startsWith("zhihu_") && tool !== imageTool && tool !== loginTool)) {
      const schema = tool.outputSchema.properties.items?.items ?? tool.outputSchema;
      assert.equal(schema.properties.url.type, "string", tool.name);
      assert.ok(schema.required.includes("url"), tool.name);
      assert.equal(Object.hasOwn(tool.inputSchema.properties, "url"), false, tool.name);
      const inlineReplies = schema.properties.inlineReplies?.items;
      if (inlineReplies) assert.ok(inlineReplies.required.includes("url"));
    }
    const info = tools.find(tool => tool.name === "zhihu_get_question");
    assert.match(info.inputSchema.properties.questionId.description, /数字字符串/);
    assert.ok(info.outputSchema.properties.title.description);
    assert.ok(info.outputSchema.properties.detailText);
    assert.ok(info.outputSchema.properties.detailImages);
    const answerDetail = tools.find(tool => tool.name === "zhihu_get_answer").outputSchema.properties;
    assert.ok(answerDetail.images);
    assert.equal(answerDetail.comments.items.properties.inlineReplies.type, "array");
    assert.ok(answerDetail.hasMoreComments);
    assert.equal(Object.hasOwn(answerDetail, "excerpt"), false);
    assert.equal(Object.hasOwn(answerDetail, "excerptImages"), false);
    assert.equal(Object.hasOwn(info.outputSchema.properties, "detailHtml"), false);
    const invalid = await client.callTool({ name: "zhihu_get_question", arguments: { questionId: 123 } });
    assert.equal(invalid.isError, true);
    assert.deepEqual(calls, []);
    const question = await client.callTool({ name: "zhihu_get_question", arguments: { questionId } });
    assert.equal(question.structuredContent.questionId, questionId);
    assert.equal(question.structuredContent.url, `https://www.zhihu.com/question/${questionId}`);
    assert.deepEqual(JSON.parse(question.content[0].text), question.structuredContent);
    const denied = await client.callTool({ name: "zhihu_get_question", arguments: { questionId: "403" } });
    assert.equal(denied.isError, true);
    assert.equal(JSON.parse(denied.content[0].text).code, "access_restricted");
    const other = await client.callTool({ name: "other_status", arguments: {} });
    assert.deepEqual(other.structuredContent, { ok: true });
    assert.deepEqual(calls, [questionId, "403"]);
    assert.throws(() => createMcpServer([provider, provider]), /Duplicate MCP tool name/);
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP returns first-page comments with the answer and supports continuation", async t => {
  const ref = { questionId: "123", answerId: "456" };
  const url = "https://www.zhihu.com/question/123/answer/456";
  const rows = Array.from({ length: 8 }, (_, index) => {
    const commentId = String(index + 1);
    return { commentId, answerId: ref.answerId, url, rootCommentId: commentId, replyToCommentId: null,
      contentText: `Comment ${commentId}`, contentStatus: "available", images: [],
      childCommentCount: 0, inlineReplies: [], repliesComplete: true };
  });
  for (const scenario of [
    { name: "empty", total: 0, expected: false },
    { name: "fewer than five", total: 3, expected: false },
    { name: "exactly five", total: 5, expected: false },
    { name: "end verified by probing", total: 5, probe: true, expected: false },
    { name: "more than five", total: 8, expected: true },
    { name: "more verified by probing", total: 8, probe: true, expected: true },
    { name: "configured limit", total: 8, limit: 2, expected: true },
    { name: "comments restricted", total: 0, restricted: true, expected: null },
    { name: "probe times out", total: 8, probe: true, timeout: true, expected: null },
  ]) {
    await t.test(scenario.name, async () => {
      const calls = [];
      const limit = scenario.limit ?? 5;
      const server = createMcpServer([createZhihuTools({
        async getAnswer(input) {
          assert.deepEqual(input, ref);
          return { ...ref, url, contentText: "Answer body", images: [], contentComplete: true, source: "ssr" };
        },
        async listComments(input) {
          calls.push(input);
          const { offset, limit } = input;
          if (scenario.restricted) throw new ZhihuError("access_restricted", "HTTP 403");
          if (scenario.timeout && offset > 0) throw new ZhihuError("request_timeout", "Timed out");
          return {
            items: rows.slice(offset, Math.min(offset + limit, scenario.total)),
            page: { offset, limit, hasMore: scenario.probe && offset === 0 ? null : offset + limit < scenario.total },
          };
        },
      }, scenario.limit)]);
      const client = new Client({ name: "test", version: "1" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      try {
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        const result = await client.callTool({ name: "zhihu_get_answer", arguments: ref });
        const preview = rows.slice(0, Math.min(limit, scenario.total));
        assert.equal(result.structuredContent.contentText, "Answer body");
        assert.deepEqual(result.structuredContent.comments, preview);
        assert.equal(result.structuredContent.hasMoreComments, scenario.expected);
        assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
        const query = { ...ref, sort: "score" };
        const expectedCalls = [{ ...query, offset: 0, limit }];
        if (scenario.probe) expectedCalls.push({ ...query, offset: limit, limit: 1 });
        assert.deepEqual(calls, expectedCalls);
        if (scenario.expected === true) {
          const next = await client.callTool({ name: "zhihu_list_comments", arguments: { ...ref, offset: preview.length } });
          assert.deepEqual(next.structuredContent.items, rows.slice(preview.length, scenario.total));
        }
      } finally {
        await client.close();
        await server.close();
      }
    });
  }
});

test("MCP returns request_timeout while the browser is still creating the page", { timeout: 5_000 }, async () => {
  const creation = Promise.withResolvers();
  const calls = [];
  const browser = {
    async createPage() {
      calls.push("creating");
      await creation.promise;
      return "work-page";
    },
    async withPage() {
      calls.push("ran");
    },
    async closePage() {
      calls.push("closed");
    },
  };
  const operations = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "0.05" }));
  const server = createMcpServer([createZhihuTools(operations)]);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "zhihu_get_question", arguments: { questionId: "123" } });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).code, "request_timeout");
    assert.deepEqual(calls, ["creating"]);
  } finally {
    creation.resolve();
    await operations.close();
    await client.close();
    await server.close();
  }
  assert.deepEqual(calls, ["creating", "closed"]);
});

test("MCP returns one image block or one error for a URL or cached answer image reference", async t => {
  const origin = "https://picx.zhimg.com";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l74AAAAASUVORK5CYII=", "base64");
  const requested = [];
  const fetchImage = async (url, options) => {
    requested.push(url);
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    options.signal.throwIfAborted();
    const headers = { "content-type": "image/png" };
    switch (new URL(url).pathname) {
      case "/redirect": return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
      case "/oversize-header": return new Response(png, { headers: { ...headers, "content-length": "2097153" } });
      case "/oversize-body": return new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers });
      case "/fake": return new Response("<html>", { headers });
      default: return new Response(png, { headers });
    }
  };
  const references = [];
  const tool = createZhihuImageTool({
    viewImage(input) {
      if (typeof input === "string") return downloadImage(input, fetchImage);
      references.push(input);
      return input.index === 3
        ? Promise.resolve({ mimeType: "image/png", data: png })
        : Promise.resolve({ code: "image_not_found", message: "Image not found" });
    },
  });
  const server = createMcpServer([{ getTools: () => [tool] }]);
  const client = new Client({ name: "test", version: "1" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = url => client.callTool({ name: tool.name, arguments: { url } });
  const expectError = async (url, code) => {
    const result = await call(url);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    assert.equal(JSON.parse(result.content[0].text).code, code);
  };

  assert.equal((await client.callTool({ name: tool.name, arguments: { urls: [`${origin}/image.png`] } })).isError, true);
  await expectError("https://zhimg.com.example.org/image.png", "invalid_url");
  assert.deepEqual(requested, []);
  const image = { type: "image", mimeType: "image/png", data: png.toString("base64") };
  const url = `${origin}/image.png`;
  const reference = { questionId: "123", answerId: "456", index: 3 };
  const callReference = args => client.callTool({ name: tool.name, arguments: args });
  assert.equal((await callReference({ ...reference, url })).isError, true);
  assert.equal((await callReference({ questionId: "123", index: 3 })).isError, true);
  assert.equal((await callReference({ ...reference, questionId: "abc" })).isError, true);
  assert.equal((await callReference({ ...reference, index: 0 })).isError, true);
  assert.deepEqual(references, []);
  assert.deepEqual(await callReference(reference), { content: [image] });
  const missing = await callReference({ ...reference, index: 4 });
  assert.equal(missing.isError, true);
  assert.equal(JSON.parse(missing.content[0].text).code, "image_not_found");
  assert.deepEqual(references, [reference, { ...reference, index: 4 }]);
  assert.deepEqual(await call(url), { content: [image] });
  assert.deepEqual(await call(url), { content: [image] });
  assert.deepEqual(requested, [url, url]);

  await expectError(`${origin}/redirect`, "redirect");
  await expectError(`${origin}/oversize-header`, "too_large");
  await expectError(`${origin}/oversize-body`, "too_large");
  await expectError(`${origin}/fake`, "unsupported_image");
  const timeout = t.mock.method(AbortSignal, "timeout", milliseconds => {
    assert.equal(milliseconds, 10_000);
    return AbortSignal.abort();
  });
  try {
    await expectError(`${origin}/slow.png`, "timeout");
  } finally {
    timeout.mock.restore();
  }
});
