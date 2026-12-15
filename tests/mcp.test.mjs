import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { ZhihuError } from "../dist/browser/page.js";
import { createMcpServer } from "../dist/mcp/server.js";
import { defineTool } from "../dist/mcp/tool.js";
import { ZhihuMcpClient } from "../dist/zhihu/mcp-client.js";

test("MCP lists schemas, validates IDs and dispatches tools from different providers", async () => {
  const questionId = "2099463451399796522";
  const calls = [];
  const provider = new ZhihuMcpClient({
    async getQuestion(id) {
      calls.push(id);
      if (id === "403") throw new ZhihuError("access_restricted", "Zhihu returned HTTP 403");
      return { questionId: id, title: "Sample", detailText: "", answerCount: 0 };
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
    assert.equal(tools.length, 7);
    const info = tools.find(tool => tool.name === "zhihu_get_question");
    assert.match(info.inputSchema.properties.questionId.description, /数字字符串/);
    assert.ok(info.outputSchema.properties.title.description);
    assert.ok(info.outputSchema.properties.detailText);
    assert.equal(Object.hasOwn(info.outputSchema.properties, "detailHtml"), false);
    const invalid = await client.callTool({ name: "zhihu_get_question", arguments: { questionId: 123 } });
    assert.equal(invalid.isError, true);
    assert.deepEqual(calls, []);
    const question = await client.callTool({ name: "zhihu_get_question", arguments: { questionId } });
    assert.equal(question.structuredContent.questionId, questionId);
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
