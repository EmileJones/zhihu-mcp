import { beforeDeadline, BrowserError, BrowserSession, checkDeadline, type PageSession } from "./browser/index.js";
import type { BrowserTabPool } from "./tab-pool/browser-tab-pool.js";
import { DefaultBrowserTabPool } from "./tab-pool/impl/default-browser-tab-pool.js";
import { getAnswerInput, listAnswersInput, type GetAnswerInput, type ListAnswersInput } from "../entity/answer.js";
import type { ZhihuClient } from "../client.js";
import type { ZhihuClientOptions } from "../entity/client-options.js";
import { listCommentsInput, listRepliesInput, type ListCommentsInput, type ListRepliesInput } from "../entity/comment.js";
import { answerImageReference, type AnswerImageReference, type ImageDownload } from "../entity/image.js";
import type { LoginOptions, LoginStatusResult, ManualHomeCheckOptions, QrLoginOptions } from "../entity/login.js";
import type { ListSnapshot, PageQuery, PageResult } from "../entity/pagination.js";
import { searchQuestionsInput, zhihuId, type SearchQuestionsInput } from "../entity/question.js";
import { ZhihuError } from "../error/index.js";
import { loginCheckFailure } from "./login-diagnostics.js";
import { runZhihuLogin } from "./login.js";
import type { CommentSnapshots } from "./pages/page.js";
import type { ZhihuTab } from "./pages/zhihu-tab.js";
import { PlaywrightZhihuTab } from "./pages/impl/playwright-zhihu-tab.js";
import { MemoryZhihuResultCache, type ZhihuCacheEntries, type ZhihuResultCache } from "./result-cache/index.js";
import { downloadImage } from "./utils/download-image.js";
import { sliceList } from "./utils/pagination.js";

type DetailKind = "question" | "answer";
type ListKind = Exclude<keyof ZhihuCacheEntries, DetailKind>;
type ListItem<K extends ListKind> = ZhihuCacheEntries[K]["items"][number];

export class PlaywrightZhihuClient implements ZhihuClient {
  private readonly tabs: BrowserTabPool;
  private readonly cache: ZhihuResultCache;
  private ownedBrowser?: BrowserSession;
  private closing?: Promise<void>;

  constructor(browser: PageSession, private readonly config: ZhihuClientOptions) {
    this.cache = new MemoryZhihuResultCache(config.resultCache);
    this.tabs = new DefaultBrowserTabPool(browser, config.pageCache);
  }

  static async open(options: ZhihuClientOptions): Promise<ZhihuClient> {
    const browser = await BrowserSession.launch(options.browser.storageStatePath, options.browser.headed);
    try {
      const client = new PlaywrightZhihuClient(browser, options);
      client.ownedBrowser = browser;
      return client;
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  }

  async checkLogin(): Promise<LoginStatusResult> {
    try {
      const { value } = await this.runInTab(Symbol(), async (tab, deadline) => ({
        value: await tab.checkLogin(this.responseTimeout, deadline), finished: true,
      }));
      return value;
    } catch (error) {
      return loginCheckFailure(error);
    }
  }

  async searchQuestions(input: SearchQuestionsInput) {
    const { keyword, ...query } = searchQuestionsInput.parse(input);
    return this.runList("search", keyword, `search:${keyword}`, query, async (tab, deadline) => {
      const read = await tab.searchQuestions(keyword, query, this.responseTimeout, deadline);
      return { ...read, finished: read.snapshot?.end === true };
    });
  }

  async getQuestion(questionId: string) {
    const id = zhihuId.parse(questionId);
    return this.runDetail("question", id, (tab, deadline) => tab.getQuestion(id, this.responseTimeout, deadline));
  }

  async listAnswers(input: ListAnswersInput) {
    const { questionId, sort, ...query } = listAnswersInput.parse(input);
    const key = `${questionId}:${sort}`;
    return this.runList("answers", key, `answers:${key}`, query, async (tab, deadline) => {
      const read = await tab.listAnswers(questionId, sort, query, this.responseTimeout, deadline);
      return { ...read, finished: read.snapshot?.end === true };
    });
  }

  async getAnswer(input: GetAnswerInput) {
    const ref = getAnswerInput.parse(input);
    return this.runDetail("answer", answerKey(ref), (tab, deadline) => tab.getAnswer(ref, this.responseTimeout, deadline));
  }

  async listComments(input: ListCommentsInput) {
    const { questionId, answerId, sort, ...query } = listCommentsInput.parse(input);
    const ref = { questionId, answerId };
    const key = answerKey(ref);
    return this.runList("comments", `${key}:${sort}`, `discussion:${key}`, query, async (tab, deadline) => {
      const { result, snapshots } = await tab.listComments(ref, sort, query, this.responseTimeout, deadline);
      this.cacheDiscussion(key, snapshots, deadline);
      return { result, finished: snapshots.finished };
    });
  }

  async listCommentReplies(input: ListRepliesInput) {
    const { questionId, answerId, rootCommentId, ...query } = listRepliesInput.parse(input);
    const ref = { questionId, answerId };
    const key = answerKey(ref);
    return this.runList("replies", `${key}:${rootCommentId}`, `discussion:${key}`, query, async (tab, deadline) => {
      const { result, snapshots } = await tab.listCommentReplies(ref, rootCommentId, query, this.responseTimeout, deadline);
      this.cacheDiscussion(key, snapshots, deadline);
      return { result, finished: snapshots.finished };
    });
  }

  async viewImage(input: string | AnswerImageReference): Promise<ImageDownload> {
    if (typeof input === "string") return downloadImage(input);
    this.checkOpen();
    const ref = answerImageReference.parse(input);
    const answer = this.cache.get("answer", answerKey(ref));
    if (!answer) return { code: "cache_miss", message: "回答详情未缓存或已过期，请先重新读取该回答。" };
    const image = answer.images.find(candidate => candidate.index === ref.index);
    if (!image) return { code: "image_not_found", message: `回答中没有第 ${ref.index} 张图。` };
    if (!image.url) return { code: "image_url_unavailable", message: `第 ${ref.index} 张图的地址不可用。` };
    return downloadImage(image.url);
  }

  private async runDetail<K extends DetailKind>(
    kind: K, key: string, read: (tab: ZhihuTab, deadline: number) => Promise<ZhihuCacheEntries[K]>,
  ): Promise<ZhihuCacheEntries[K]> {
    this.checkOpen();
    const cached = this.cache.get(kind, key);
    if (cached) return cached;
    const { value } = await this.runInTab(`${kind}:${key}`, async (tab, deadline) => {
      const queued = this.cache.get(kind, key);
      if (queued) return { value: queued, finished: true };
      const value = await read(tab, deadline);
      checkDeadline(deadline);
      this.cache.set(kind, key, value);
      return { value, finished: true };
    });
    return value;
  }

  private async runList<K extends ListKind>(
    kind: K, key: string, tabKey: string, query: Required<PageQuery>,
    read: (tab: ZhihuTab, deadline: number) => Promise<{
      result: PageResult<ListItem<K>>;
      snapshot?: ZhihuCacheEntries[K];
      finished: boolean;
    }>,
  ): Promise<PageResult<ListItem<K>>> {
    this.checkOpen();
    const cached = this.cache.get(kind, key);
    if (covers(cached, query)) return sliceList<ListItem<K>>(cached.items, cached.end, query);

    const { value } = await this.runInTab(tabKey, async (tab, deadline) => {
      const queued = this.cache.get(kind, key);
      if (covers(queued, query)) return { value: sliceList<ListItem<K>>(queued.items, queued.end, query), finished: false };
      const { result, snapshot, finished } = await read(tab, deadline);
      checkDeadline(deadline);
      if (snapshot && (snapshot.end || snapshot.items.length > 0)) this.cache.set(kind, key, snapshot);
      return { value: result, finished };
    });
    return value;
  }

  private cacheDiscussion(key: string, snapshots: CommentSnapshots, deadline: number): void {
    checkDeadline(deadline);
    for (const [sort, snapshot] of snapshots.comments) {
      if (snapshot.end || snapshot.items.length > 0) this.cache.set("comments", `${key}:${sort}`, snapshot);
    }
    for (const [rootId, snapshot] of snapshots.replies) {
      if (snapshot.end || snapshot.items.length > 0) this.cache.set("replies", `${key}:${rootId}`, snapshot);
    }
  }

  private get responseTimeout(): number {
    return this.config.browser.responseTimeoutMs;
  }

  close(): Promise<void> {
    return (this.closing ??= this.closeResources());
  }

  private async closeResources(): Promise<void> {
    this.cache.close();
    try {
      await this.tabs.close();
    } finally {
      await this.ownedBrowser?.close();
    }
  }

  private checkOpen(): void {
    if (this.closing) throw new ZhihuError("browser_unavailable", "Zhihu client is closing");
  }

  private async runInTab<Result>(
    key: string | symbol, task: (tab: ZhihuTab, deadlineMs: number) => Promise<{ value: Result; finished: boolean }>,
  ): Promise<{ value: Result; finished: boolean }> {
    this.checkOpen();
    const deadlineMs = performance.now() + this.config.pageCache.taskTimeoutSeconds * 1_000;
    const tab = await this.tabs.acquire(key, deadlineMs);
    let closeTab = true;
    let timedOut = false;
    try {
      this.checkOpen();
      checkDeadline(deadlineMs);
      const outcome = await task(tab, deadlineMs);
      closeTab = outcome.finished;
      return outcome;
    } catch (error) {
      timedOut = (error instanceof BrowserError || error instanceof ZhihuError) && error.code === "request_timeout";
      throw error;
    } finally {
      const release = closeTab
        ? tab.close().catch(() => undefined).then(() => this.tabs.release(tab))
        : this.tabs.release(tab);
      if (timedOut) void release.catch(() => undefined);
      else await beforeDeadline(release, deadlineMs);
    }
  }
}

function answerKey({ questionId, answerId }: GetAnswerInput): string {
  return `${questionId}:${answerId}`;
}

function covers<Snapshot extends ListSnapshot<unknown>>(
  value: Snapshot | undefined, query: Required<PageQuery>,
): value is Snapshot {
  return value !== undefined && (value.end || value.items.length >= query.offset + query.limit);
}

export const openZhihuClient = PlaywrightZhihuClient.open;

export function loginInBrowser(options: LoginOptions): Promise<void> {
  return runZhihuLogin(options, "browser");
}

export function loginWithQrCode(options: QrLoginOptions): Promise<void> {
  return runZhihuLogin(options, "qr");
}

export async function openHomeForManualCheck({ storageStatePath, signal, onNavigation }: ManualHomeCheckOptions): Promise<void> {
  if (signal?.aborted) return;
  const browser = await BrowserSession.launch(storageStatePath, true);
  const finished = Promise.withResolvers<void>();
  const stop = () => finished.resolve();
  const tab = new PlaywrightZhihuTab(browser, undefined, stop);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    if (signal?.aborted) return;
    await tab.open();
    const navigation = tab.openHomeForManualCheck(20_000)
      .catch(() => undefined)
      .then(status => {
        if (!signal?.aborted) onNavigation?.(status);
      });
    await Promise.race([finished.promise, navigation.then(() => finished.promise)]);
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser.close();
  }
}
