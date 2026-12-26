import { beforeDeadline, BrowserError, BrowserSession, checkDeadline, type PageSession } from "./browser/index.js";
import { BrowserTabPool } from "./browser-tab-pool.js";
import { getAnswerInput, listAnswersInput, type AnswerSummary, type GetAnswerInput, type ListAnswersInput } from "../entity/answer.js";
import type { ZhihuClient } from "../client.js";
import type { ZhihuClientOptions } from "../entity/client-options.js";
import { listCommentsInput, listRepliesInput, type CommentReply, type ListCommentsInput, type ListRepliesInput, type RootComment } from "../entity/comment.js";
import type { LoginOptions, LoginStatusResult, ManualHomeCheckOptions, QrLoginOptions } from "../entity/login.js";
import type { CompletedPageResults, ZhihuAnswerPage, ZhihuQuestionPage, ZhihuSearchPage } from "./pages/page.js";
import type { PageQuery, PageResult } from "../entity/pagination.js";
import { searchQuestionsInput, zhihuId, type QuestionHit, type SearchQuestionsInput } from "../entity/question.js";
import { ZhihuError } from "../error/index.js";
import { downloadImage } from "./utils/download-image.js";
import { inspectLogin, loginCheckFailure } from "./login-diagnostics.js";
import { runZhihuLogin } from "./login.js";
import { emptyPage, pageStop } from "./utils/pagination.js";
import { withZhihuTab, type ZhihuTabBinding, type ZhihuTabPages } from "./pages/zhihu-tab.js";

type TabKey = string | symbol;
type TabQueryState = ZhihuTabBinding & {
  finished?: boolean;
  search?: ZhihuSearchPage;
  question?: ZhihuQuestionPage;
  answer?: ZhihuAnswerPage;
};
type TabTask<Result> = (tab: ZhihuTabPages, data: TabQueryState, deadlineMs: number) => Promise<Result>;

class CompletedListCache<Item> {
  private readonly entries = new Map<string, { results: CompletedPageResults<Item>; expiresAt: number }>();

  constructor(private readonly config: ZhihuClientOptions["pageCache"]) {}

  read(key: string, query: Required<PageQuery>): PageResult<Item> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.expiresAt <= performance.now()) return undefined;
    this.remember(key, entry.results);
    return entry.results.read(query);
  }

  remember(key: string, results: CompletedPageResults<Item>): void {
    this.entries.delete(key);
    this.entries.set(key, { results, expiresAt: performance.now() + this.config.idleTtlMs });
    if (this.entries.size > this.config.maxPages) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

export class PlaywrightZhihuClient implements ZhihuClient {
  private readonly tabs: BrowserTabPool<TabKey, TabQueryState>;
  private readonly completedSearches: CompletedListCache<QuestionHit>;
  private readonly completedAnswers: CompletedListCache<AnswerSummary>;
  private readonly completedComments: CompletedListCache<RootComment>;
  private readonly completedReplies: CompletedListCache<CommentReply>;
  private ownedBrowser?: BrowserSession;
  private closing?: Promise<void>;

  constructor(private readonly browser: PageSession, private readonly config: ZhihuClientOptions) {
    this.tabs = new BrowserTabPool(browser, config.pageCache);
    this.completedSearches = new CompletedListCache(config.pageCache);
    this.completedAnswers = new CompletedListCache(config.pageCache);
    this.completedComments = new CompletedListCache(config.pageCache);
    this.completedReplies = new CompletedListCache(config.pageCache);
  }

  static async open(options: ZhihuClientOptions): Promise<ZhihuClient> {
    const browser = await BrowserSession.launch(options.browser.storageStatePath, options.browser.headed);
    const client = new PlaywrightZhihuClient(browser, options);
    client.ownedBrowser = browser;
    return client;
  }

  async checkLogin(): Promise<LoginStatusResult> {
    try {
      return await this.runInTab(Symbol(), true, tab => inspectLogin(tab.home(), this.responseTimeout));
    } catch (error) {
      return loginCheckFailure(error);
    }
  }

  async searchQuestions(input: SearchQuestionsInput): Promise<PageResult<QuestionHit>> {
    const { keyword, ...query } = searchQuestionsInput.parse(input);
    const key = `search:${keyword}`;
    return this.runList(key, key, query, this.completedSearches, async (tab, data, deadlineMs) => {
      if (!data.search) {
        if (query.offset !== 0) return emptyPage(query, "offset_not_loaded");
        try {
          const home = await tab.home().openForSearch(this.responseTimeout);
          data.search = await home.submitSearch(keyword, this.responseTimeout);
        } catch (error) {
          return emptyPage(query, pageStop(error));
        }
      }
      const result = await data.search.read(query, this.responseTimeout);
      checkDeadline(deadlineMs);
      const completed = data.search.completedResults();
      if (completed) {
        this.completedSearches.remember(key, completed);
        data.finished = true;
      }
      return result;
    });
  }

  async getQuestion(questionId: string) {
    const validated = zhihuId.parse(questionId);
    return this.runInTab(Symbol(), true, async tab => {
      const question = await tab.question(validated).open(this.responseTimeout);
      return question.readDetail(this.responseTimeout);
    });
  }

  async listAnswers(input: ListAnswersInput): Promise<PageResult<AnswerSummary>> {
    const { questionId, sort, ...query } = listAnswersInput.parse(input);
    const key = `answers:${questionId}:${sort}`;
    return this.runList(key, key, query, this.completedAnswers, async (tab, data, deadlineMs) => {
      const question = data.question ??= tab.question(questionId);
      const result = await question.readAnswers(sort, query, this.responseTimeout);
      checkDeadline(deadlineMs);
      const completed = question.completedAnswers(sort);
      if (completed) {
        this.completedAnswers.remember(key, completed);
        data.finished = true;
      }
      return result;
    });
  }

  async getAnswer(input: GetAnswerInput) {
    const ref = getAnswerInput.parse(input);
    return this.runInTab(Symbol(), true, async tab => {
      const answer = await tab.answer(ref).open(this.responseTimeout);
      return answer.readDetail(this.responseTimeout);
    });
  }

  async listComments(input: ListCommentsInput): Promise<PageResult<RootComment>> {
    const { questionId, answerId, sort, ...query } = listCommentsInput.parse(input);
    const key = `comments:${questionId}:${answerId}`;
    return this.runList(key, `${key}:${sort}`, query, this.completedComments, async (tab, data, deadlineMs) => {
      const answer = data.answer ??= tab.answer({ questionId, answerId });
      data.finished = false;
      const result = await answer.readComments(sort, query, this.responseTimeout);
      checkDeadline(deadlineMs);
      data.finished = this.cacheCompletedComments(key, answer);
      return result;
    });
  }

  async listCommentReplies(input: ListRepliesInput): Promise<PageResult<CommentReply>> {
    const { questionId, answerId, rootCommentId, ...query } = listRepliesInput.parse(input);
    const key = `comments:${questionId}:${answerId}`;
    return this.runList(key, `${key}:${rootCommentId}`, query, this.completedReplies, async (tab, data, deadlineMs) => {
      const answer = data.answer ??= tab.answer({ questionId, answerId });
      const result = await answer.readReplies(rootCommentId, query, this.responseTimeout);
      checkDeadline(deadlineMs);
      data.finished = this.cacheCompletedComments(key, answer);
      return result;
    });
  }

  viewImage(url: string) {
    return downloadImage(url);
  }

  private runList<Item>(
    pageKey: string, resultKey: string, query: Required<PageQuery>, completed: CompletedListCache<Item>,
    task: TabTask<PageResult<Item>>,
  ): Promise<PageResult<Item>> {
    this.tabs.checkOpen();
    const cached = completed.read(resultKey, query);
    if (cached) return Promise.resolve(cached);
    return this.runInTab(pageKey, query.offset === 0, task,
      () => completed.read(resultKey, query) ?? emptyPage(query, "offset_not_loaded"));
  }

  private get responseTimeout(): number {
    return this.config.browser.responseTimeoutMs;
  }

  close(): Promise<void> {
    return (this.closing ??= this.closeResources());
  }

  private async closeResources(): Promise<void> {
    try {
      await this.tabs.close();
    } finally {
      this.completedSearches.clear();
      this.completedAnswers.clear();
      this.completedComments.clear();
      this.completedReplies.clear();
      await this.ownedBrowser?.close();
    }
  }

  private async runInTab<Result>(
    key: TabKey, create: boolean, task: TabTask<Result>, onMissing?: () => Result,
  ): Promise<Result> {
    const timeoutSeconds = this.config.pageCache.taskTimeoutSeconds;
    const deadlineMs = performance.now() + timeoutSeconds * 1_000;
    const entry = await this.tabs.acquire(key, create, timeoutSeconds);
    if (!entry) {
      checkDeadline(deadlineMs);
      if (onMissing) return onMissing();
      throw new ZhihuError("browser_unavailable", "The work page was unavailable");
    }
    let pageReady = false;
    let timedOut = false;
    try {
      const id = await beforeDeadline(entry.id, deadlineMs);
      this.tabs.checkOpen();
      checkDeadline(deadlineMs);
      pageReady = true;
      const remainingSeconds = (deadlineMs - performance.now()) / 1_000;
      return await withZhihuTab(this.browser, id, remainingSeconds,
        tab => task(tab, entry.data, deadlineMs), entry.data);
    } catch (error) {
      timedOut = (error instanceof BrowserError || error instanceof ZhihuError) && error.code === "request_timeout";
      throw error;
    } finally {
      const keep = pageReady && typeof key === "string" && !entry.data.finished;
      const release = this.tabs.release(key, entry, keep);
      if (timedOut) void release.catch(() => undefined);
      else await beforeDeadline(release, deadlineMs);
    }
  }

  private cacheCompletedComments(key: string, answer: ZhihuAnswerPage): boolean {
    const completed = answer.completedComments();
    if (!completed) return false;
    for (const [sort, results] of completed.comments) this.completedComments.remember(`${key}:${sort}`, results);
    for (const [rootId, results] of completed.replies) this.completedReplies.remember(`${key}:${rootId}`, results);
    return true;
  }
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
  signal?.addEventListener("abort", stop, { once: true });
  try {
    if (signal?.aborted) return;
    const pageId = await browser.createPage(stop);
    const navigation = withZhihuTab(browser, pageId, undefined, tab => tab.home().openForManualCheck(20_000))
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
