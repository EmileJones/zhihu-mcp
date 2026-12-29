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
import { BrowserSession } from "../dist/zhihu/impl/browser/index.js";
import { loadConfig } from "../dist/config.js";
import { createQrImageOutput, writeTerminalQrCode } from "../dist/app/qr-output.js";
import { HomePage } from "../dist/zhihu/impl/pages/impl/home-page.js";
import { AnswerPage } from "../dist/zhihu/impl/pages/impl/answer-page.js";
import { PlaywrightZhihuTab } from "../dist/zhihu/impl/pages/impl/playwright-zhihu-tab.js";
import { createMcpServer, createZhihuTools } from "../dist/mcp/index.js";
import { PlaywrightZhihuClient } from "../dist/zhihu/impl/playwright-zhihu-client.js";
import { loginInBrowser, loginWithQrCode } from "../dist/zhihu/index.js";

const origin = "https://www.zhihu.com";
const questionId = "2099463451399796522";
const answerId = "2108470689497879025";
const rootCommentId = "11623453195";
const answerPath = `/question/${questionId}/answer/${answerId}`;
const commentsPath = `/api/v4/comment_v5/answers/${answerId}/root_comment`;
const chartUrl = "https://picx.zhimg.com/chart.png";
const thirdImage = "https://picx.zhimg.com/third.png";
const answer = { id: answerId, question: { id: questionId },
  excerpt: `<img src="${chartUrl}">`,
  content: `<p>Answer body</p><p><img src="${chartUrl}" alt="Chart"> <img src="https://example.test/photo.png"> <img src="${thirdImage}"></p>`,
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
  const operations = new PlaywrightZhihuClient(browser,
    loadConfig({ ZHIHU_MAX_PAGES: "1", ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS: "1" }));
  const server = createMcpServer([createZhihuTools(operations)]);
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

test("login diagnostics require readable data from the first recommendation", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const session = await BrowserSession.launch(undefined, false);
  const config = loadConfig({ ZHIHU_MAX_PAGES: "1" });
  const operations = new PlaywrightZhihuClient(session, {
    ...config, browser: { ...config.browser, responseTimeoutMs: 1_000 },
  });
  const visited = [];
  const articlePath = "/p/123";
  const articleUrl = `https://zhuanlan.zhihu.com${articlePath}`;
  const recommendation = link => `<article class="TopstoryItem-isRecommend">
    <h2 class="ContentItem-title"><a href="${link}">推荐帖子</a></h2></article>`;
  let scenario = "logged_in";
  try {
    const setupId = await session.createPage();
    const context = await session.withPage(setupId, async page => {
      const context = page.context();
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin && url.href !== articleUrl) return route.abort();
        visited.push(url.pathname);
        const html = (body, status = 200) => route.fulfill({ status, contentType: "text/html; charset=utf-8", body });
        if (url.pathname === "/") {
          if (scenario === "unauthorized") return html("Unauthorized", 401);
          if (scenario === "limited") return html("Rate limited", 429);
          if (scenario === "restricted") return html("Forbidden", 403);
          if (scenario === "verification") return html("<title>安全验证 - 知乎</title>", 403);
          if (scenario === "signin") return html("<script>history.replaceState(null, '', '/signin')</script>");
          if (scenario === "public") return html("<main>公开首页</main>");
          if (scenario === "timeout") return;
          const first = scenario.startsWith("article") ? articleUrl : answerPath;
          const feed = scenario === "no_feed" ? "" : recommendation(first) + recommendation("/question/999");
          return html(`<header><button class="AppHeader-profileEntry">账号</button></header><main>${feed}</main>`);
        }
        if (url.pathname === answerPath) {
          if (scenario === "post_restricted") return html("Forbidden", 403);
          const answers = scenario === "unreadable" ? {} : { [answerId]: answer };
          return html(`<script id="js-initialData" type="application/json">${JSON.stringify({
            initialState: { entities: { answers } },
          })}</script>`);
        }
        if (url.href === articleUrl) {
          if (scenario === "article_reloads" && visited.length === 2) {
            return html("<script>setTimeout(() => location.reload(), 50)</script>", 403);
          }
          if (scenario === "article_blocked") return html("Forbidden", 403);
          return html(`<script id="js-initialData" type="application/json">${JSON.stringify({
            initialState: { entities: { articles: { "123": { id: "123", title: "文章", content: "<p>正文</p>" } } } },
          })}</script>`);
        }
        return html("Unexpected request", 404);
      });
      return context;
    });
    await session.closePage(setupId);
    assert.equal((await operations.checkLogin()).status, "login_required");
    assert.deepEqual(visited, []);
    await context.addCookies([{ name: "z_c0", value: "fixture", url: origin }]);
    for (const [fixture, expected] of Object.entries({
      logged_in: "logged_in", article: "logged_in", article_reloads: "logged_in", article_blocked: "access_restricted",
      public: "unknown", no_feed: "unknown",
      unreadable: "unknown", post_restricted: "access_restricted", unauthorized: "login_required",
      signin: "login_required", restricted: "access_restricted",
      verification: "verification_required", limited: "rate_limited", timeout: "unknown",
    })) {
      scenario = fixture;
      visited.length = 0;
      const result = await operations.checkLogin();
      assert.equal(result.status, expected, JSON.stringify({ fixture, visited, result }));
      const post = fixture.startsWith("article") ? articlePath
        : ["logged_in", "unreadable", "post_restricted"].includes(fixture) ? answerPath : undefined;
      const expectedVisits = post ? ["/", post] : ["/"];
      if (fixture === "article_reloads") expectedVisits.push(articlePath);
      assert.deepEqual(visited, expectedVisits, fixture);
      assert.equal(context.pages().length, 0, fixture);
    }
  } finally {
    await Promise.allSettled([operations.close(), session.close()]);
  }
});

test("login saves a snapshot only after reaching a normal Zhihu page with a session cookie", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async t => {
  const output = await mkdtemp(join(tmpdir(), "zhihu-login-test-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const storageStatePath = join(output, "storage-state.json");
  const existing = '{"cookies":[],"origins":[]}';
  await writeFile(storageStatePath, existing);

  for (const scenario of ["cancel", "timeout", "success"]) {
    const session = await BrowserSession.launch(undefined, false);
    const setupId = await session.createPage();
    const context = await session.withPage(setupId, async page => page.context());
    await context.addCookies([{ name: "z_c0", value: "fixture", url: origin }]);
    const destination = scenario === "success" ? "/" : "/captcha";
    await context.route(`${origin}/signin`, route => route.fulfill({
      contentType: "text/html",
      body: `<title>知乎</title><script>history.replaceState(null, "", ${JSON.stringify(destination)})</script>`,
    }));
    const launch = t.mock.method(BrowserSession, "launch", async (snapshot, headed) => {
      assert.equal(snapshot, undefined);
      assert.equal(headed, true);
      return session;
    });
    const signal = scenario === "cancel" ? AbortSignal.timeout(250) : undefined;
    try {
      const timeoutMs = scenario === "success" ? 2_000 : 250;
      const login = loginInBrowser({ storageStatePath, timeoutMs, signal });
      if (scenario === "success") {
        await login;
        const state = JSON.parse(await readFile(storageStatePath, "utf8"));
        assert.equal(state.cookies.find(cookie => cookie.name === "z_c0")?.value, "fixture");
      } else {
        await assert.rejects(login, scenario === "cancel" ? { name: "TimeoutError" } : { code: "request_timeout" });
        assert.equal(await readFile(storageStatePath, "utf8"), existing);
      }
      assert.equal(context.pages().length, 0);
    } finally {
      launch.mock.restore();
      await session.close();
    }
  }
});

test("QR login publishes each refreshed PNG once and the app renders and removes its output", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async t => {
  const output = await mkdtemp(join(tmpdir(), "zhihu-image-test-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const image = await createQrImageOutput(output);
  const storageStatePath = join(output, "storage-state.json");
  const session = await BrowserSession.launch(undefined, false);
  const setupId = await session.createPage();
  const context = await session.withPage(setupId, async page => page.context());
  const firstQr = (await toBuffer("fixture-qr-first")).toString("base64");
  const secondQr = (await toBuffer("fixture-qr-second")).toString("base64");
  await context.route(`${origin}/**`, route => route.fulfill({
    contentType: "text/html",
    body: `<canvas class="Qrcode-qrcode"></canvas><script>
      async function draw(encoded) {
        const image = new Image();
        image.src = "data:image/png;base64," + encoded;
        await image.decode();
        const canvas = document.querySelector("canvas");
        canvas.width = canvas.height = image.width;
        canvas.getContext("2d").drawImage(image, 0, 0);
      }
      draw("${firstQr}");
      setTimeout(() => draw("${secondQr}"), 2400);
    </script>`,
  }));
  t.mock.method(BrowserSession, "launch", async (snapshot, headed) => {
    assert.equal(snapshot, undefined);
    assert.equal(headed, false);
    return session;
  });
  const messages = [];
  t.mock.method(console, "log", message => messages.push(message));
  const payloads = [];
  try {
    await loginWithQrCode({
      storageStatePath,
      timeoutMs: 10_000,
      async onQrCode({ mimeType, data }) {
        assert.equal(mimeType, "image/png");
        writeTerminalQrCode(data);
        await image.write(data);
        const path = messages.at(-1).replace(/^QR_CODE_PATH=/, "");
        assert.deepEqual(await readFile(path), data);
        const png = PNG.sync.read(data);
        const qr = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
        payloads.push(qr?.data);
        if (qr?.data === "fixture-qr-second") {
          await context.addCookies([{ name: "z_c0", value: "fixture", url: origin }]);
          const signInPage = context.pages().find(page => page.url() === `${origin}/signin`);
          await signInPage.goto(origin);
        }
      },
    });
    assert.deepEqual(payloads, ["fixture-qr-first", "fixture-qr-second"]);
    assert.equal(messages.length, 4);
    assert.equal(messages[1], messages[3]);
    for (const message of [messages[0], messages[2]]) {
      assert.match(message, /[█▀▄]/);
      assert.doesNotMatch(message, /fixture-qr/);
    }
  } finally {
    await Promise.all([session.close(), image.close()]);
  }
  assert.deepEqual(await readdir(output), ["storage-state.json"]);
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
      server: { transport: "http" },
      browser: { profileDir: ".", headed: false },
    }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js", "serve", "--transport", "stdio"],
      env: { ...process.env, ZHIHU_CONFIG: configPath },
    });
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 8);
  } finally {
    await client.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("home hands its work page to the same answer page used for direct reads", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 20_000,
}, async () => {
  const session = await BrowserSession.launch(undefined, false);
  const tab = new PlaywrightZhihuTab(session);
  const visited = [];
  try {
    const pageId = await tab.open();
    await session.withPage(pageId, page => page.context().route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      visited.push(url.pathname);
      if (url.pathname === "/") return route.fulfill({
        contentType: "text/html",
        body: document(`<header><button class="AppHeader-profileEntry">账号</button></header>
          <main><article class="TopstoryItem-isRecommend"><h2 class="ContentItem-title">
          <a href="${answerPath}">推荐帖子</a></h2></article></main>`),
      });
      return serveFixture(route, []);
    }));
    const timeout = 1_000;
    await tab.execute(async () => {
      const home = await new HomePage(tab).open(timeout);
      assert.equal(await home.waitForAccountMenu(timeout), true);
      const recommended = await home.openFirstRecommendation(timeout);
      assert.ok(recommended);
      const detail = await recommended.readDetail(timeout);
      assert.equal(detail.answerId, answerId);
      await assert.rejects(async () => home.waitForAccountMenu(timeout), { code: "browser_unavailable" });
      const direct = await new AnswerPage(tab, { questionId, answerId }).open(timeout);
      assert.deepEqual(await direct.readDetail(timeout), detail);
      await assert.rejects(recommended.readDetail(timeout), { code: "browser_unavailable" });
    });
    assert.deepEqual(visited, ["/", answerPath, answerPath]);
  } finally {
    await session.close();
  }
});

test("MCP tools replay expired tabs and serve cached data after a tab closes", {
  skip: process.env.ZHIHU_TEST_BROWSER !== "1",
  timeout: 50_000,
}, async t => {
  const browser = await BrowserSession.launch(undefined, false);
  const client = new Client({ name: "tools-test", version: "1" });
  let zhihu;
  let server;
  try {
    const setupPageId = await browser.createPage();
    const searches = [];
    const observed = [];
    let openPages;
    let rejectFirstHomepage = true;
    const reloadOnFirstVisit = new Set([`/question/${questionId}`, answerPath]);
    await browser.withPage(setupPageId, async page => {
      const context = page.context();
      openPages = () => context.pages().map(openedPage => new URL(openedPage.url()).pathname);
      context.on("page", openedPage => openedPage.on("pageerror", error => observed.push(error.message)));
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        observed.push(url.pathname);
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/" && rejectFirstHomepage) {
          rejectFirstHomepage = false;
          return route.fulfill({ status: 403, contentType: "text/html", body: document("Forbidden") });
        }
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
    zhihu = new PlaywrightZhihuClient(browser, loadConfig({ ZHIHU_PAGE_IDLE_TTL_MS: "1800" }));
    server = createMcpServer([createZhihuTools(zhihu)]);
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
    assert.equal((await client.listTools()).tools.length, 8);
    assert.deepEqual(await call("zhihu_search_questions", { keyword: "A", limit: 20 }), {
      items: [], page: { offset: 0, limit: 20, hasMore: null },
    });
    const firstPageA = await call("zhihu_search_questions", { keyword: "A", limit: 20 });
    assert.equal(firstPageA.items[0].questionId, "1");
    assert.equal(firstPageA.items[0].url, `${origin}/question/1`);
    assert.equal(firstPageA.items[0].title, "A 1");
    assert.deepEqual(firstPageA.items[0].titleImages, []);
    assert.deepEqual(firstPageA.items[0].excerptImages, [{ index: 1, url: chartUrl }]);
    assert.deepEqual(firstPageA.items[0].matchedAnswerIds, ["991"]);
    assert.deepEqual((await call("zhihu_search_questions", { keyword: "A", offset: 1, limit: 1 })).items,
      firstPageA.items.slice(1, 2));
    assert.deepEqual(searches, ["A:0"]);
    await call("zhihu_search_questions", { keyword: "B", limit: 20 });
    const question = await call("zhihu_get_question", { questionId });
    assert.equal(question.questionId, questionId);
    assert.equal(question.url, `${origin}/question/${questionId}`);
    assert.equal(question.detailText, "Fixture detail");
    assert.deepEqual(question.detailImages, []);
    assert.equal(Object.hasOwn(question, "detailHtml"), false);
    assert.equal(observed.filter(path => path === `/question/${questionId}`).length, 2);
    const pageA = await call("zhihu_search_questions", { keyword: "A", offset: 20, limit: 10 });
    assert.equal(pageA.items[0].questionId, "21");
    assert.equal(pageA.items.length, 10);
    assert.deepEqual(openPages(), ["/search"]);
    assert.deepEqual(await call("zhihu_search_questions", { keyword: "A", offset: 20, limit: 10 }), pageA);
    assert.deepEqual(searches, ["A:0", "B:0", "A:20"]);
    const answers = await call("zhihu_list_answers", { questionId, limit: 1 });
    assert.deepEqual(answers.items.map(item => item.answerId), [answerId]);
    assert.equal(answers.items[0].url, `${origin}${answerPath}`);
    assert.equal(answers.items[0].excerpt, "[图片1]");
    assert.deepEqual(answers.items[0].excerptImages, [{ index: 1, url: chartUrl }]);
    assert.ok(openPages().includes(`/question/${questionId}`));
    const viewIndexed = index => client.callTool({ name: "zhihu_view_image", arguments: { questionId, answerId, index } });
    const imageError = async (index, code) => {
      const error = await viewIndexed(index);
      assert.equal(error.isError, true);
      assert.equal(JSON.parse(error.content[0].text).code, code);
    };
    await imageError(3, "cache_miss");
    const result = await call("zhihu_get_answer", { questionId, answerId });
    assert.equal(result.url, `${origin}${answerPath}`);
    assert.equal(result.contentText, "Answer body\n\n[图片1：Chart] [图片2] [图片3]");
    assert.deepEqual(result.images, [{ index: 1, url: chartUrl }, { index: 2, url: null }, { index: 3, url: thirdImage }]);
    assert.ok(openPages().includes(answerPath));
    const png = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    const imageFetch = t.mock.method(globalThis, "fetch", async url => {
      assert.equal(url, thirdImage);
      return new Response(png, { headers: { "content-type": "image/png" } });
    });
    const image = await viewIndexed(3);
    assert.deepEqual(image.content, [{ type: "image", mimeType: "image/png", data: png.toString("base64") }]);
    assert.equal(imageFetch.mock.callCount(), 1);
    imageFetch.mock.restore();
    await imageError(2, "image_url_unavailable");
    await imageError(4, "image_not_found");
    assert.deepEqual(await call("zhihu_get_answer", { questionId, answerId }), result);
    assert.equal(Object.hasOwn(result, "excerpt"), false);
    assert.equal(Object.hasOwn(result, "excerptImages"), false);
    assert.equal(observed.filter(path => path === answerPath).length, 3);
    const comments = await call("zhihu_list_comments", { questionId, answerId });
    assert.deepEqual(result.comments, comments.items);
    assert.equal(result.hasMoreComments, false);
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
    assert.equal(observed.filter(path => path === answerPath).length, 3);
    assert.deepEqual(await call("zhihu_list_comments", { questionId, answerId }), comments);
    assert.deepEqual(await call("zhihu_list_comment_replies", { questionId, answerId, rootCommentId }), replies);
    assert.ok(!openPages().includes(answerPath));
    await call("zhihu_search_questions", { keyword: "C", limit: 20 });
    await delay(1100);
    await call("zhihu_search_questions", { keyword: "B", limit: 1 });
    await delay(800);
    const expired = await call("zhihu_search_questions", { keyword: "C", offset: 20, limit: 10 });
    assert.equal(expired.items[0].questionId, "121");
    assert.deepEqual(expired.page, { offset: 20, limit: 10, hasMore: false });
    assert.deepEqual(searches.filter(search => search.startsWith("C:")), ["C:0", "C:0", "C:20"]);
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
