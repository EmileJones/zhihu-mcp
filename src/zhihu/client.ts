import { beforeDeadline, BrowserError, BrowserSession, checkDeadline, type PageSession } from "./browser/index.js";
import { getAnswerInput, listAnswersInput, type AnswerSummary, type GetAnswerInput, type ListAnswersInput } from "./entity/answer.js";
import type { ZhihuClientOptions, ZhihuQueryClient } from "./entity/client.js";
import { listCommentsInput, listRepliesInput, type CommentReply, type ListCommentsInput, type ListRepliesInput, type RootComment } from "./entity/comment.js";
import type { LoginOptions, LoginStatusResult, ManualHomeCheckOptions, QrLoginOptions } from "./entity/login.js";
import type { PageQuery, PageResult } from "./entity/pagination.js";
import { searchQuestionsInput, zhihuId, type QuestionHit, type SearchQuestionsInput } from "./entity/question.js";
import { ZhihuError } from "./error/index.js";
import { downloadImage } from "./image.js";
import { inspectLogin, loginCheckFailure } from "./login-diagnostics.js";
import { runZhihuLogin } from "./login.js";
import { PageCache } from "./page-cache.js";
import type { AnswerPage } from "./pages/answer-page.js";
import type { QuestionPage } from "./pages/question-page.js";
import type { SearchPage } from "./pages/search-page.js";
import { emptyPage, pageStop, type Collection } from "./utils/pagination.js";
import { withZhihuPage, type ZhihuWorkPage } from "./work-page.js";

type PageKey = string | symbol;
type PageData = {
  work?: ZhihuWorkPage;
  finished?: boolean;
  search?: SearchPage;
  question?: QuestionPage;
  answer?: AnswerPage;
};
type PageTask<Result> = (work: ZhihuWorkPage, data: PageData, deadlineMs: number) => Promise<Result>;

class CompletedLists<Item> {
  private readonly entries = new Map<string, { results: Collection<Item>; expiresAt: number }>();

  constructor(private readonly config: ZhihuClientOptions["pageCache"]) {}

  read(key: string, query: Required<PageQuery>): PageResult<Item> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.expiresAt <= performance.now()) return undefined;
    this.remember(key, entry.results);
    return entry.results.read(query);
  }

  remember(key: string, results: Collection<Item>): void {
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

export class ZhihuClient implements ZhihuQueryClient {
  private readonly pages: PageCache<PageKey, PageData>;
  private readonly completedSearches: CompletedLists<QuestionHit>;
  private readonly completedAnswers: CompletedLists<AnswerSummary>;
  private readonly completedComments: CompletedLists<RootComment>;
  private readonly completedReplies: CompletedLists<CommentReply>;
  private ownedBrowser?: BrowserSession;
  private closing?: Promise<void>;

  /** @internal Use ZhihuClient.open in application code. */
  constructor(private readonly browser: PageSession, private readonly config: ZhihuClientOptions) {
    this.pages = new PageCache(browser, config.pageCache);
    this.completedSearches = new CompletedLists(config.pageCache);
    this.completedAnswers = new CompletedLists(config.pageCache);
    this.completedComments = new CompletedLists(config.pageCache);
    this.completedReplies = new CompletedLists(config.pageCache);
  }

  static async open(options: ZhihuClientOptions): Promise<ZhihuClient> {
    const browser = await BrowserSession.launch(options.browser.storageStatePath, options.browser.headed);
    const client = new ZhihuClient(browser, options);
    client.ownedBrowser = browser;
    return client;
  }

  static loginInBrowser(options: LoginOptions): Promise<void> {
    return runZhihuLogin(options, "browser");
  }

  static loginWithQrCode(options: QrLoginOptions): Promise<void> {
    return runZhihuLogin(options, "qr");
  }

  static async openHomeForManualCheck({ storageStatePath, signal, onNavigation }: ManualHomeCheckOptions): Promise<void> {
    if (signal?.aborted) return;
    const browser = await BrowserSession.launch(storageStatePath, true);
    const finished = Promise.withResolvers<void>();
    const stop = () => finished.resolve();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      if (signal?.aborted) return;
      const pageId = await browser.createPage(stop);
      const navigation = withZhihuPage(browser, pageId, undefined, work => work.home().openForManualCheck(20_000))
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

  async checkLogin(): Promise<LoginStatusResult> {
    try {
      return await this.runPage(Symbol(), true, work => inspectLogin(work.home(), this.responseTimeout));
    } catch (error) {
      return loginCheckFailure(error);
    }
  }

  async searchQuestions(input: SearchQuestionsInput): Promise<PageResult<QuestionHit>> {
    const { keyword, ...query } = searchQuestionsInput.parse(input);
    const key = `search:${keyword}`;
    return this.runList(key, key, query, this.completedSearches, async (work, data, deadlineMs) => {
      if (!data.search) {
        if (query.offset !== 0) return emptyPage(query, "offset_not_loaded");
        try {
          const home = await work.home().openForSearch(this.responseTimeout);
          data.search = await home.submitSearch(keyword, this.responseTimeout);
        } catch (error) {
          return emptyPage(query, pageStop(error));
        }
      }
      const result = await data.search.read(query, this.responseTimeout);
      checkDeadline(deadlineMs);
      if (data.search.results.end) {
        this.completedSearches.remember(key, data.search.results);
        data.finished = true;
      }
      return result;
    });
  }

  async getQuestion(questionId: string) {
    const validated = zhihuId.parse(questionId);
    return this.runPage(Symbol(), true, async work => {
      const question = await work.question(validated).open(this.responseTimeout);
      return question.readDetail(this.responseTimeout);
    });
  }

  async listAnswers(input: ListAnswersInput): Promise<PageResult<AnswerSummary>> {
    const { questionId, sort, ...query } = listAnswersInput.parse(input);
    const key = `answers:${questionId}:${sort}`;
    return this.runList(key, key, query, this.completedAnswers, async (work, data, deadlineMs) => {
      const question = data.question ??= work.question(questionId);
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
    return this.runPage(Symbol(), true, async work => {
      const answer = await work.answer(ref).open(this.responseTimeout);
      return answer.readDetail(this.responseTimeout);
    });
  }

  async listComments(input: ListCommentsInput): Promise<PageResult<RootComment>> {
    const { questionId, answerId, sort, ...query } = listCommentsInput.parse(input);
    const key = `comments:${questionId}:${answerId}`;
    return this.runList(key, `${key}:${sort}`, query, this.completedComments, async (work, data, deadlineMs) => {
      const answer = data.answer ??= work.answer({ questionId, answerId });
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
    return this.runList(key, `${key}:${rootCommentId}`, query, this.completedReplies, async (work, data, deadlineMs) => {
      const answer = data.answer ??= work.answer({ questionId, answerId });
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
    pageKey: string, resultKey: string, query: Required<PageQuery>, completed: CompletedLists<Item>,
    task: PageTask<PageResult<Item>>,
  ): Promise<PageResult<Item>> {
    this.pages.checkOpen();
    const cached = completed.read(resultKey, query);
    if (cached) return Promise.resolve(cached);
    return this.runPage(pageKey, query.offset === 0, task,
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
      await this.pages.close();
    } finally {
      this.completedSearches.clear();
      this.completedAnswers.clear();
      this.completedComments.clear();
      this.completedReplies.clear();
      await this.ownedBrowser?.close();
    }
  }

  private async runPage<Result>(
    key: PageKey, create: boolean, task: PageTask<Result>, onMissing?: () => Result,
  ): Promise<Result> {
    const timeoutSeconds = this.config.pageCache.taskTimeoutSeconds;
    const deadlineMs = performance.now() + timeoutSeconds * 1_000;
    const entry = await this.pages.acquire(key, create, timeoutSeconds);
    if (!entry) {
      checkDeadline(deadlineMs);
      if (onMissing) return onMissing();
      throw new ZhihuError("browser_unavailable", "The work page was unavailable");
    }
    let pageReady = false;
    let timedOut = false;
    try {
      const id = await beforeDeadline(entry.id, deadlineMs);
      this.pages.checkOpen();
      checkDeadline(deadlineMs);
      pageReady = true;
      const remainingSeconds = (deadlineMs - performance.now()) / 1_000;
      return await withZhihuPage(this.browser, id, remainingSeconds,
        work => task(work, entry.data, deadlineMs), entry.data);
    } catch (error) {
      timedOut = (error instanceof BrowserError || error instanceof ZhihuError) && error.code === "request_timeout";
      throw error;
    } finally {
      const keep = pageReady && typeof key === "string" && !entry.data.finished;
      const release = this.pages.release(key, entry, keep);
      if (timedOut) void release.catch(() => undefined);
      else await beforeDeadline(release, deadlineMs);
    }
  }

  private cacheCompletedComments(key: string, answer: AnswerPage): boolean {
    const completed = answer.completedComments();
    if (!completed) return false;
    for (const [sort, results] of completed.comments) this.completedComments.remember(`${key}:${sort}`, results);
    for (const [rootId, results] of completed.replies) this.completedReplies.remember(`${key}:${rootId}`, results);
    return true;
  }
}
