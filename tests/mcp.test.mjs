import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { ZhihuError } from "../dist/browser/page.js";
import { createMcpServer } from "../dist/mcp/server.js";
import { defineTool } from "../dist/mcp/tool.js";
import { ZhihuMcpClient } from "../dist/zhihu/mcp-client.js";
import { viewImagesTool } from "../dist/zhihu/operations/view-images.js";

test("MCP lists schemas, validates IDs and dispatches tools from different providers", async () => {
  const questionId = "2099463451399796522";
  const calls = [];
  const provider = new ZhihuMcpClient({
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
    assert.equal(tools.length, 8);
    assert.ok(tools.some(tool => tool.name === "zhihu_view_images"));
    for (const tool of tools.filter(tool => tool.name.startsWith("zhihu_") && tool.name !== "zhihu_view_images")) {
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

test("MCP views a batch of images and reports failures in request order", async t => {
  const origin = "https://picx.zhimg.com";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l74AAAAASUVORK5CYII=", "base64");
  const requested = [];
  const tool = viewImagesTool(async (url, options) => {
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
  const call = urls => client.callTool({ name: tool.name, arguments: { urls } });

  assert.equal((await call([])).isError, true);
  assert.equal((await call(Array(5).fill(`${origin}/image.png`))).isError, true);
  const foreign = "https://zhimg.com.example.org/image.png";
  const batch = await call([`${origin}/first.png`, foreign, `${origin}/redirect`, `${origin}/second.png`]);
  assert.deepEqual(batch.structuredContent.images, [
    { index: 1, url: `${origin}/first.png`, ok: true, mimeType: "image/png" },
    { index: 2, url: foreign, ok: false, reason: "invalid_url" },
    { index: 3, url: `${origin}/redirect`, ok: false, reason: "redirect" },
    { index: 4, url: `${origin}/second.png`, ok: true, mimeType: "image/png" },
  ]);
  assert.deepEqual(requested, [`${origin}/first.png`, `${origin}/redirect`, `${origin}/second.png`]);
  assert.deepEqual(JSON.parse(batch.content[0].text), batch.structuredContent);
  const image = { type: "image", mimeType: "image/png", data: png.toString("base64") };
  assert.deepEqual(batch.content.slice(1), [
    { type: "text", text: "图片 1" }, image, { type: "text", text: "图片 4" }, image,
  ]);

  const failures = await call(["oversize-header", "oversize-body", "fake"].map(path => `${origin}/${path}`));
  assert.deepEqual(failures.structuredContent.images.map(item => item.reason),
    ["too_large", "too_large", "unsupported_image"]);
  const timeout = t.mock.method(AbortSignal, "timeout", milliseconds => {
    assert.equal(milliseconds, 10_000);
    return AbortSignal.abort();
  });
  try {
    assert.equal((await call([`${origin}/slow.png`])).structuredContent.images[0].reason, "timeout");
  } finally {
    timeout.mock.restore();
  }
});
