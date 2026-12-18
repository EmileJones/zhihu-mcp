import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { toBuffer } from "qrcode";
import { test } from "node:test";
import { BrowserSession } from "../dist/browser/session.js";
import { loadConfig } from "../dist/config/load.js";
import { createQrCodeDisplay, createQrCodeImage } from "../dist/login/qrcode.js";
import { waitForZhihuLogin } from "../dist/login/session.js";
import { createMcpServer } from "../dist/mcp/server.js";
import { BrowserZhihuClient } from "../dist/zhihu/browser-client.js";
import { ZhihuMcpClient } from "../dist/zhihu/mcp-client.js";

const origin = "https://www.zhihu.com";
const questionId = "2099463451399796522";
const answerId = "2108470689497879025";
const rootCommentId = "11623453195";
const answerPath = `/question/${questionId}/answer/${answerId}`;
const commentsPath = `/api/v4/comment_v5/answers/${answerId}/root_comment`;
const chartUrl = "https://picx.zhimg.com/chart.png";
const answer = { id: answerId, question: { id: questionId },
  excerpt: `<img src="${chartUrl}">`,
  content: `<p>Answer body</p><p><img src="${chartUrl}" alt="Chart"> <img src="https://example.test/photo.png"></p>`,
  contentNeedTruncated: false };
const firstComment = { id: rootCommentId, content: `Root <img src="${chartUrl}">`, child_comment_count: 2,
  child_comments: [{ id: "11", content: `First <img src="${chartUrl}">`, reply_root_comment_id: rootCommentId }] };

test("a fresh context restores login and queues operations independently for each page", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), "zhihu-login-test-"));
  const statePath = join(profile, "storage-state.json");
  const server = createServer((request, response) => {
    if (request.url === "/signin") {
      response.setHeader("Set-Cookie", "fixture_login=active; Path=/; HttpOnly; Max-Age=600");
    }
    response.end(request.headers.cookie ?? "");
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await BrowserSession.launch(statePath, false);
    try {
      const loginPageId = await login.createPage();
      await login.withPage(loginPageId, async page => {
        await page.goto(`${url}/signin`);
        await page.evaluate(() => localStorage.setItem("fixture", "active"));
      });
      await login.saveStorageState(statePath);
    } finally {
      await login.close();
    }
    const service = await BrowserSession.launch(statePath, false);
    try {
      const pageId = await service.createPage();
      assert.equal(await service.withPage(pageId, async page => (await page.goto(url)).text()), "fixture_login=active");
      assert.equal(await service.withPage(pageId, page => page.evaluate(() => localStorage.getItem("fixture"))), "active");
      const events = [];
      let entered;
      const started = new Promise(resolve => { entered = resolve; });
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const first = service.withPage(pageId, async () => {
        events.push("first");
        entered();
        await gate;
        throw new Error("test failure");
      });
      await started;
      const second = service.withPage(pageId, async () => events.push("second"));
      const closed = service.closePage(pageId);
      const firstFailed = assert.rejects(first, /test failure/);
      try {
        const otherPage = (async () => {
          const otherId = await service.createPage();
          await service.withPage(otherId, page => page.goto(url));
          await service.closePage(otherId);
          events.push("other page");
        })();
        await Promise.race([otherPage, delay(3_000).then(() => assert.fail("another page was blocked"))]);
        assert.deepEqual(events, ["first", "other page"]);
      } finally {
        release();
      }
      await firstFailed;
      await second;
      await closed;
      assert.deepEqual(events, ["first", "other page", "second"]);
      await assert.rejects(service.withPage(pageId, async () => assert.fail("closed page was exposed")),
        { code: "browser_unavailable" });

      const remainingPageId = await service.createPage();
      const active = Promise.withResolvers();
      const waitingForPage = service.withPage(remainingPageId, async page => {
        active.resolve();
        await page.locator("#never-present").waitFor();
      });
      await active.promise;
      const queued = service.withPage(remainingPageId, async () => assert.fail("ran during shutdown"));
      const stopped = service.close();
      await assert.rejects(waitingForPage);
      await assert.rejects(queued, { code: "browser_unavailable" });
      await assert.rejects(service.createPage(), { code: "browser_unavailable" });
      await stopped;
    } finally {
      await service.close();
    }
  } finally {
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test("work pages block image and video requests on each navigation", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const received = [];
  const server = createServer((request, response) => {
    received.push(request.url);
    switch (request.url) {
      case "/":
        return response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html>
          <link rel="stylesheet" href="/style">
          <img src="/picture">
          <video preload="auto" src="/movie"></video>
          <script src="/script"></script>`);
      case "/style":
        return response.writeHead(200, { "Content-Type": "text/css" }).end("body { color: rgb(1, 2, 3) }");
      case "/script":
        return response.writeHead(200, { "Content-Type": "text/javascript" }).end(`
          fetch('/data').then(response => response.json()).then(data => {
            document.body.dataset.result = data.result;
          });
        `);
      case "/data":
        return response.writeHead(200, { "Content-Type": "application/json" }).end('{"result":"ready"}');
      default:
        return response.writeHead(404).end();
    }
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const url = `http://127.0.0.1:${server.address().port}/`;
  let session;
  try {
    session = await BrowserSession.launch(undefined, false);
    const normalId = await session.createPage();
    await session.withPage(normalId, page => page.goto(url));
    assert.ok(received.includes("/picture"));
    assert.ok(received.includes("/movie"));
    await session.closePage(normalId);
    received.length = 0;

    const workId = await session.createPage(undefined, { blockMedia: true });
    await session.withPage(workId, async page => {
      const blocked = [];
      page.on("requestfailed", request => blocked.push(new URL(request.url()).pathname));
      for (const navigate of [() => page.goto(url), () => page.reload()]) {
        await navigate();
        await page.waitForSelector('body[data-result="ready"]');
        assert.equal(await page.locator("body").evaluate(body => getComputedStyle(body).color), "rgb(1, 2, 3)");
      }
      assert.deepEqual(blocked.sort(), ["/movie", "/movie", "/picture", "/picture"]);
    });
    assert.deepEqual(received.filter(path => path !== "/favicon.ico").sort(),
      ["/", "/", "/data", "/data", "/script", "/script", "/style", "/style"]);
  } finally {
    await session?.close();
    server.close();
  }
});

test("page deadlines remove queued operations and reject running operations before close completes", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const session = await BrowserSession.launch(undefined, false);
  const releaseActive = Promise.withResolvers();
  const releaseClose = Promise.withResolvers();
  try {
    const closed = Promise.withResolvers();
    const pageId = await session.createPage(closed.resolve);
    const otherId = await session.createPage();
    const first = session.withPage(pageId, () => releaseActive.promise);
    await assert.rejects(session.withPage(pageId, () => assert.fail("expired operation ran"),
      0.05), { code: "request_timeout" });
    releaseActive.resolve("first result");
    assert.equal(await first, "first result");
    assert.equal(await session.withPage(pageId, page => page.isClosed()), false);

    const closeStarted = Promise.withResolvers();
    const active = session.withPage(pageId, async page => {
      const close = page.close.bind(page);
      page.close = async () => {
        closeStarted.resolve();
        await releaseClose.promise;
        return close();
      };
      await page.locator("#never-present").waitFor();
    }, 0.15);
    const queued = session.withPage(pageId, () => assert.fail("ran on a timed-out page"));
    const queuedRejected = assert.rejects(queued, { code: "browser_unavailable" });
    await assert.rejects(active, { code: "request_timeout" });
    await closeStarted.promise;
    await queuedRejected;
    assert.equal(await session.withPage(otherId, page => page.title()), "");
    const closing = session.closePage(pageId);
    releaseClose.resolve();
    await closing;
    await closed.promise;
    await assert.rejects(session.withPage(pageId, () => assert.fail("closed page was exposed")),
      { code: "browser_unavailable" });
  } finally {
    releaseActive.resolve();
    releaseClose.resolve();
    await session.close();
  }
});

test("MCP reports a running browser task timeout before releasing the page slot", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const session = await BrowserSession.launch(undefined, false);
  const releaseClose = Promise.withResolvers();
  const closeStarted = Promise.withResolvers();
  const navigated = Promise.withResolvers();
  const calls = [];
  const browser = {
    async createPage(onClose, options) {
      const pageId = await session.createPage(onClose, options);
      calls.push("created");
      if (calls.length > 1) {
        await session.withPage(pageId, page => page.route(`${origin}/**`, route => route.fulfill({ status: 429 })));
        return pageId;
      }
      await session.withPage(pageId, async page => {
        const close = page.close.bind(page);
        page.close = async () => {
          closeStarted.resolve();
          await releaseClose.promise;
          return close();
        };
        await page.route(`${origin}/**`, () => {
          navigated.resolve();
        });
      });
      return pageId;
    },
    withPage: session.withPage.bind(session),
    closePage: session.closePage.bind(session),
  };
  const operations = new BrowserZhihuClient(browser,
    loadConfig({ ZHIHU_MAX_PAGES: "1", ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "1" }));
  const server = createMcpServer([new ZhihuMcpClient(operations)]);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const expired = client.callTool({ name: "zhihu_get_question", arguments: { questionId } });
    const result = await expired;
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).code, "request_timeout");
    await navigated.promise;
    await closeStarted.promise;

    const next = operations.searchQuestions({ keyword: "python" });
    await assert.rejects(next, { code: "request_timeout" });
    assert.deepEqual(calls, ["created"]);

    releaseClose.resolve();
    await assert.rejects(operations.getQuestion(questionId), { code: "rate_limited" });
    assert.deepEqual(calls, ["created", "created"]);
  } finally {
    releaseClose.resolve();
    await operations.close();
    await client.close();
    await server.close();
    await session.close();
  }
});

test("login detection waits for a session cookie and a normal Zhihu page", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const session = await BrowserSession.launch(undefined, false);
  try {
    const pageId = await session.createPage();
    await session.withPage(pageId, page => page.route(`${origin}/**`, route => route.fulfill({
      contentType: "text/html",
      body: "<title>知乎</title>",
      headers: new URL(route.request().url()).pathname === "/signin"
        ? { "set-cookie": "z_c0=fixture; Path=/; HttpOnly; Secure" }
        : {},
    })));

    for (const path of ["/", "/signin", "/captcha"]) {
      await session.withPage(pageId, page => page.goto(`${origin}${path}`));
      await assert.rejects(waitForZhihuLogin(session, pageId, AbortSignal.timeout(100)), { name: "AbortError" });
    }

    await session.withPage(pageId, page => page.goto(origin));
    await waitForZhihuLogin(session, pageId, AbortSignal.timeout(1_000));
  } finally {
    await session.close();
  }
});

test("login renders each new browser QR code once in the terminal and as a temporary PNG", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async t => {
  const output = await mkdtemp(join(tmpdir(), "zhihu-image-test-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const paths = [];
  const image = await createQrCodeImage(message => {
    assert.match(message, /^QR_CODE_PATH=/);
    paths.push(message.slice("QR_CODE_PATH=".length));
  }, output);
  t.after(() => image.close());
  const session = await BrowserSession.launch(undefined, false);
  try {
    const pageId = await session.createPage();
    await session.withPage(pageId, async page => {
      const imageOrigin = "https://assets.zhihu.com";
      await page.route(`${imageOrigin}/*.png`, async route => {
        const name = new URL(route.request().url()).pathname;
        await route.fulfill({ contentType: "image/png", body: await toBuffer(name) });
      });
      await page.route(`${origin}/signin`, route => route.fulfill({
        contentType: "text/html",
        body: '<canvas class="Qrcode-qrcode"></canvas>',
      }));
      await page.goto(`${origin}/signin`);
      const messages = [];
      const display = createQrCodeDisplay(message => messages.push(message));
      await display(page);
      await image.onPending(page);
      assert.equal(messages.length, 0);
      assert.equal(paths.length, 0);

      for (const value of ["fixture-qr-first", "fixture-qr-second"]) {
        await page.locator("canvas").evaluate(async (canvas, dataUrl) => {
          const image = new Image();
          image.src = dataUrl;
          await image.decode();
          canvas.width = image.width;
          canvas.height = image.height;
          canvas.getContext("2d").drawImage(image, 0, 0);
        }, `${imageOrigin}/${value}.png`);
        await display(page);
        await display(page);
        await image.onPending(page);
        await image.onPending(page);
        const png = PNG.sync.read(await readFile(paths.at(-1)));
        const qr = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
        assert.equal(qr?.data, `/${value}.png`);
      }
      assert.equal(messages.length, 2);
      assert.notEqual(messages[0], messages[1]);
      for (const message of messages) {
        assert.match(message, /[█▀▄]/);
        assert.doesNotMatch(message, /fixture-qr/);
      }
      assert.equal(paths.length, 2);
      assert.equal(paths[0], paths[1]);
    });
  } finally {
    await session.close();
  }
  await image.close();
  assert.deepEqual(await readdir(output), []);
});

function document(body, state) {
  return `<!doctype html><html><meta charset="utf-8"><body>${body}${state
    ? `<script id="js-initialData" type="application/json">${JSON.stringify({ initialState: state })}</script>`
    : ""}</body></html>`;
}

async function serveFixture(route, addresses) {
  const url = new URL(route.request().url());
  if (url.pathname === "/") return route.fulfill({
    contentType: "text/html",
    body: document('<form action="/search"><input name="q" role="combobox"></form>'),
  });
  if (url.pathname === "/search") return route.fulfill({
    contentType: "text/html",
    body: document(`<script>
      const query = new URLSearchParams(location.search).get("q");
      const search = offset => fetch("/api/v4/search_v3?" + new URLSearchParams({ q: query, offset }));
      search("0");
      addEventListener("wheel", () => search("20"), { once: true });
    </script>`),
  });
  if (url.pathname === "/api/v4/search_v3") {
    const keyword = url.searchParams.get("q");
    const offset = Number(url.searchParams.get("offset"));
    addresses.push(`${keyword}:${offset}`);
    const firstId = keyword === "A" ? 1 : 101;
    return route.fulfill({ json: {
      data: Array.from({ length: offset ? 10 : 20 }, (_, index) => {
        const id = String(firstId + offset + index);
        const title = `${keyword} ${offset + index + 1}`;
        const object = !offset && index === 0
          ? { type: "answer", id: `99${id}`, excerpt: answer.excerpt, question: { id, type: "question", name: title } }
          : { type: "question", id, title };
        return { type: "search_result", object };
      }),
      paging: { is_end: offset > 0 },
    } });
  }
  if (url.pathname === "/question/403") return route.fulfill({ status: 403 });
  if (url.pathname === `/question/${questionId}`) return route.fulfill({
    contentType: "text/html",
    body: document("", {
      entities: { questions: { [questionId]: {
        id: questionId, title: "Fixture question", detail: "<p>Fixture detail</p>", answerCount: 2,
      } },
        answers: { [answerId]: answer } },
      question: { answers: { [questionId]: {
        ids: [{ targetType: "answer", target: answerId }],
        next: `${origin}/api/v4/questions/${questionId}/feeds?offset=1`, isDrained: false,
      } } },
    }),
  });
  if (url.pathname === `/api/v4/questions/${questionId}/feeds`) {
    return route.fulfill({ json: { data: [{ target: { ...answer, id: "12" } }], paging: { is_end: true } } });
  }
  if (url.pathname === answerPath) return route.fulfill({
    contentType: "text/html",
    body: document(`<div class="AnswerItem" name="${answerId}"><button class="ContentItem-action"
      onclick="fetch('${commentsPath}?order_by=score'); document.querySelector('aside').hidden = false">2 条评论</button></div>
      <aside hidden><div data-comment-id="${rootCommentId}">Root
        <button onclick="fetch('/api/v4/comment_v5/comment/${rootCommentId}/child_comment')">展开其他 1 条回复</button>
      </div></aside>`, { entities: { answers: { [answerId]: answer } } }),
  });
  if (url.pathname === commentsPath) {
    return route.fulfill({ json: { data: [firstComment], paging: { is_end: true } } });
  }
  if (url.pathname === `/api/v4/comment_v5/comment/${rootCommentId}/child_comment`) {
    return route.fulfill({ json: {
      data: [...firstComment.child_comments, { id: "12", content: "Second", reply_root_comment_id: rootCommentId,
        reply_comment_id: "11" }], paging: { is_end: true },
    } });
  }
  return route.fulfill({ status: 404 });
}

test("stdio starts the service with its own Chromium", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), "zhihu-mcp-test-"));
  const client = new Client({ name: "stdio-test", version: "1" });
  try {
    const configPath = join(profile, "config.json");
    await writeFile(configPath, JSON.stringify({
      server: { transport: "stdio" },
      browser: { profileDir: ".", headed: false },
    }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js"],
      env: { ...process.env, ZHIHU_CONFIG: configPath },
    });
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 7);
  } finally {
    await client.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("MCP tools expire idle searches and read details after a document reload", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 50_000,
}, async () => {
  const browser = await BrowserSession.launch(undefined, false);
  const client = new Client({ name: "tools-test", version: "1" });
  let zhihu;
  let server;
  try {
    const setupPageId = await browser.createPage();
    const searches = [];
    const observed = [];
    let openPages;
    const reloadOnFirstVisit = new Set([`/question/${questionId}`, answerPath]);
    await browser.withPage(setupPageId, async page => {
      const context = page.context();
      openPages = () => context.pages().map(openedPage => new URL(openedPage.url()).pathname);
      context.on("page", openedPage => openedPage.on("pageerror", error => observed.push(error.message)));
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        observed.push(url.pathname);
        if (url.origin !== origin) return route.abort();
        if (reloadOnFirstVisit.delete(url.pathname)) {
          return route.fulfill({
            status: 403,
            contentType: "text/html",
            body: document("<script>setTimeout(() => location.reload(), 50)</script>"),
          });
        }
        return serveFixture(route, searches);
      });
    });
    await browser.closePage(setupPageId);
    zhihu = new BrowserZhihuClient(browser, loadConfig({ ZHIHU_PAGE_IDLE_TTL_MS: "1800" }));
    server = createMcpServer([new ZhihuMcpClient(zhihu)]);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const text = result.content[0].text;
      assert.doesNotMatch(text, /"(?:contentHtml|cachedCount|stopReason)"\s*:/);
      assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(result.structuredContent)));
      return result.structuredContent;
    };
    assert.equal((await client.listTools()).tools.length, 7);
    const firstPageA = await call("zhihu_search_questions", { keyword: "A", limit: 20 });
    assert.equal(firstPageA.items[0].questionId, "1");
    assert.equal(firstPageA.items[0].url, `${origin}/question/1`);
    assert.equal(firstPageA.items[0].title, "A 1");
    assert.deepEqual(firstPageA.items[0].titleImages, []);
    assert.deepEqual(firstPageA.items[0].excerptImages, [{ index: 1, url: chartUrl }]);
    assert.deepEqual(firstPageA.items[0].matchedAnswerIds, ["991"]);
    await call("zhihu_search_questions", { keyword: "B", limit: 20 });
    const pageA = await call("zhihu_search_questions", { keyword: "A", offset: 20, limit: 10 });
    assert.equal(pageA.items[0].questionId, "21");
    assert.equal(pageA.items.length, 10);
    assert.deepEqual(openPages(), ["/search"]);
    assert.deepEqual(await call("zhihu_search_questions", { keyword: "A", offset: 20, limit: 10 }), pageA);
    assert.deepEqual(searches, ["A:0", "B:0", "A:20"]);
    const question = await call("zhihu_get_question", { questionId });
    assert.equal(question.questionId, questionId);
    assert.equal(question.url, `${origin}/question/${questionId}`);
    assert.equal(question.detailText, "Fixture detail");
    assert.deepEqual(question.detailImages, []);
    assert.equal(Object.hasOwn(question, "detailHtml"), false);
    assert.equal(observed.filter(path => path === `/question/${questionId}`).length, 2);
    const answers = await call("zhihu_list_answers", { questionId, limit: 1 });
    assert.deepEqual(answers.items.map(item => item.answerId), [answerId]);
    assert.equal(answers.items[0].url, `${origin}${answerPath}`);
    assert.equal(answers.items[0].excerpt, "[图片1]");
    assert.deepEqual(answers.items[0].excerptImages, [{ index: 1, url: chartUrl }]);
    assert.ok(openPages().includes(`/question/${questionId}`));
    const result = await call("zhihu_get_answer", { questionId, answerId });
    assert.equal(result.url, `${origin}${answerPath}`);
    assert.equal(result.contentText, "Answer body\n\n[图片1：Chart] [图片2]");
    assert.deepEqual(result.images, [{ index: 1, url: chartUrl }, { index: 2, url: null }]);
    assert.equal(Object.hasOwn(result, "excerpt"), false);
    assert.equal(Object.hasOwn(result, "excerptImages"), false);
    assert.equal(observed.filter(path => path === answerPath).length, 2);
    const comments = await call("zhihu_list_comments", { questionId, answerId });
    assert.equal(comments.items[0]?.commentId, rootCommentId, JSON.stringify({ comments, observed }));
    assert.equal(comments.items[0].url, `${origin}${answerPath}`);
    assert.deepEqual(comments.items[0].inlineReplies.map(reply => reply.url), [`${origin}${answerPath}`]);
    assert.deepEqual(comments.items[0].images, [{ index: 1, url: chartUrl }]);
    assert.deepEqual(comments.items[0].inlineReplies[0].images, [{ index: 1, url: chartUrl }]);
    assert.ok(openPages().includes(answerPath));
    const nextAnswers = await call("zhihu_list_answers", { questionId, offset: 1, limit: 1 });
    assert.deepEqual(nextAnswers.items.map(item => item.answerId), ["12"]);
    assert.deepEqual(nextAnswers.page, { offset: 1, limit: 1, hasMore: false });
    assert.ok(!openPages().includes(`/question/${questionId}`));
    const cachedAnswers = await call("zhihu_list_answers", { questionId, offset: 1, limit: 1 });
    assert.deepEqual(cachedAnswers, nextAnswers);
    assert.ok(!openPages().includes(`/question/${questionId}`));
    const replies = await call("zhihu_list_comment_replies", { questionId, answerId, rootCommentId });
    assert.equal(replies.items[1]?.replyToCommentId, "11", JSON.stringify(replies));
    assert.deepEqual(replies.items.map(reply => reply.url), [`${origin}${answerPath}`, `${origin}${answerPath}`]);
    assert.deepEqual(replies.items.map(reply => reply.images), [[{ index: 1, url: chartUrl }], []]);
    assert.ok(!openPages().includes(answerPath));
    assert.deepEqual(await call("zhihu_list_comments", { questionId, answerId }), comments);
    assert.deepEqual(await call("zhihu_list_comment_replies", { questionId, answerId, rootCommentId }), replies);
    assert.ok(!openPages().includes(answerPath));
    await call("zhihu_search_questions", { keyword: "C", limit: 20 });
    await delay(1100);
    await call("zhihu_search_questions", { keyword: "B", limit: 1 });
    await delay(800);
    const expired = await call("zhihu_search_questions", { keyword: "C", offset: 20, limit: 10 });
    assert.deepEqual(expired, { items: [], page: { offset: 20, limit: 10, hasMore: null } });
    assert.deepEqual(openPages(), ["/search"]);
    const pageB = await call("zhihu_search_questions", { keyword: "B", offset: 20, limit: 10 });
    assert.equal(pageB.items[0].questionId, "121");
    const denied = await client.callTool({ name: "zhihu_get_question", arguments: { questionId: "403" } });
    assert.equal(denied.isError, true);
    assert.equal(JSON.parse(denied.content[0].text).code, "access_restricted");
    assert.equal(observed.filter(path => path === "/question/403").length, 1);
  } finally {
    await Promise.allSettled([client.close(), server?.close(), zhihu?.close()]);
    await browser.close();
  }
});
