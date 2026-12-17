import type { Page } from "playwright";
import { beforeDeadline, checkDeadline } from "../browser/deadline.js";
import { ZhihuError } from "../browser/page.js";
import type { PageSession, PageState } from "../browser/session.js";
import type { AppConfig } from "../config/types.js";
import { getAnswerInput, listAnswersInput, type AnswerSummary, type GetAnswerInput, type ListAnswersInput } from "./entity/answer.js";
import { listCommentsInput, listRepliesInput, type CommentReply, type ListCommentsInput, type ListRepliesInput, type RootComment } from "./entity/comment.js";
import { pageStop, type PageQuery, type PageResult, type PageStopReason } from "./entity/pagination.js";
import { searchQuestionsInput, zhihuId, type QuestionHit, type SearchQuestionsInput } from "./entity/question.js";
import { readAnswer } from "./operations/answer-detail.js";
import { AnswerList } from "./operations/answer-list.js";
import { CommentList } from "./operations/comment-list.js";
import { readQuestion } from "./operations/question-detail.js";
import { QuestionSearch } from "./operations/question-search.js";
import { ReplyList } from "./operations/reply-list.js";
import { PageCache } from "./page-cache.js";
import type { ZhihuOperations } from "./operations.js";
import { type Collection, fillPage } from "./utils/pagination.js";

type PageList<Item> = {
  results: Collection<Item>;
  load(page: Page, timeout: number): Promise<number>;
};
type ListEntry<List> = { list: List; revision: number; stop?: PageStopReason };
type CommentState = {
  lists: Map<"score" | "ts", ListEntry<CommentList>>;
  replies: Map<string, { list: ReplyList; stop?: PageStopReason }>;
  active?: ListEntry<CommentList>;
  viewingReplies?: boolean;
};
type PageKey = string | symbol;
type PageData = {
  finished?: boolean;
  search?: QuestionSearch;
  answers?: ListEntry<AnswerList>;
  comments?: CommentState;
};
type PageTask<Result> = (page: Page, state: PageState, data: Partial<PageData>, deadlineMs: number) => Promise<Result>;

class CompletedLists<Item> {
  private readonly entries = new Map<string, { results: Collection<Item>; expiresAt: number }>();

  constructor(private readonly config: AppConfig["pageCache"]) {}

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

export class BrowserZhihuClient implements ZhihuOperations {
  private readonly pages: PageCache<PageKey, PageData>;
  private readonly completedSearches: CompletedLists<QuestionHit>;
  private readonly completedAnswers: CompletedLists<AnswerSummary>;
  private readonly completedComments: CompletedLists<RootComment>;
  private readonly completedReplies: CompletedLists<CommentReply>;

  constructor(private readonly browser: PageSession, private readonly config: Pick<AppConfig, "browser" | "pageCache">) {
    this.pages = new PageCache(browser, config.pageCache);
    this.completedSearches = new CompletedLists(config.pageCache);
    this.completedAnswers = new CompletedLists(config.pageCache);
    this.completedComments = new CompletedLists(config.pageCache);
    this.completedReplies = new CompletedLists(config.pageCache);
  }

  async searchQuestions(input: SearchQuestionsInput): Promise<PageResult<QuestionHit>> {
    const { keyword, ...query } = searchQuestionsInput.parse(input);
    const key = `search:${keyword}`;
    this.pages.checkOpen();
    const cached = this.completedSearches.read(key, query);
    if (cached) return cached;
    return this.runPage(key, query.offset === 0, async (page, state, data, deadlineMs) => {
      const search = data.search ??= new QuestionSearch(keyword);
      const result = await search.read(page, state, query, this.config.browser.responseTimeoutMs);
      checkDeadline(deadlineMs);
      if (search.results.end) {
        this.completedSearches.remember(key, search.results);
        data.finished = true;
      }
      return result;
    }, () => this.completedSearches.read(key, query) ?? this.empty(query, "offset_not_loaded"));
  }

  async getQuestion(questionId: string) {
    const validated = zhihuId.parse(questionId);
    return this.runPage(Symbol(), true, page => readQuestion(page, validated, this.config.browser.responseTimeoutMs));
  }

  async listAnswers(input: ListAnswersInput): Promise<PageResult<AnswerSummary>> {
    const { questionId, sort, ...query } = listAnswersInput.parse(input);
    const key = `answers:${questionId}:${sort}`;
    this.pages.checkOpen();
    const cached = this.completedAnswers.read(key, query);
    if (cached) return cached;
    return this.runPage(key, query.offset === 0, async (page, state, data, deadlineMs) => {
      let answers = data.answers;
      if (!answers) {
        if (query.offset !== 0) return this.empty<AnswerSummary>(query, "offset_not_loaded");
        const list = new AnswerList(questionId, sort);
        try {
          await list.open(page, this.config.browser.responseTimeoutMs);
        } catch (error) {
          return list.results.read(query, pageStop(error));
        }
        answers = { list, revision: state.revision };
        data.answers = answers;
      }
      const result = await this.readList(answers, query, page, answers.revision === state.revision);
      checkDeadline(deadlineMs);
      if (answers.list.results.end) {
        this.completedAnswers.remember(key, answers.list.results);
        data.finished = true;
      }
      return result;
    }, () => this.completedAnswers.read(key, query) ?? this.empty(query, "offset_not_loaded"));
  }

  async getAnswer(input: GetAnswerInput) {
    const ref = getAnswerInput.parse(input);
    return this.runPage(Symbol(), true, page => readAnswer(page, ref, this.config.browser.responseTimeoutMs));
  }

  async listComments(input: ListCommentsInput): Promise<PageResult<RootComment>> {
    const { questionId, answerId, sort, ...query } = listCommentsInput.parse(input);
    const key = `comments:${questionId}:${answerId}`;
    const resultKey = `${key}:${sort}`;
    this.pages.checkOpen();
    const cached = this.completedComments.read(resultKey, query);
    if (cached) return cached;
    return this.runPage(key, query.offset === 0, async (page, state, data, deadlineMs) => {
      const context: CommentState = data.comments ??= { lists: new Map(), replies: new Map() };
      let comments = context.lists.get(sort);
      if (!comments) {
        if (query.offset !== 0) return this.empty<RootComment>(query, "offset_not_loaded");
        data.finished = false;
        context.active = undefined;
        context.viewingReplies = false;
        const list = new CommentList({ questionId, answerId }, sort);
        try {
          await list.open(page, this.config.browser.responseTimeoutMs);
        } catch (error) {
          return list.results.read(query, pageStop(error));
        }
        comments = { list, revision: state.revision };
        context.lists.set(sort, comments);
        context.active = comments;
      }
      const canContinue = context.active === comments && comments.revision === state.revision && !context.viewingReplies;
      const result = await this.readList(comments, query, page, canContinue);
      checkDeadline(deadlineMs);
      data.finished = this.cacheCompletedComments(key, context);
      return result;
    }, () => this.completedComments.read(resultKey, query) ?? this.empty(query, "offset_not_loaded"));
  }

  async listCommentReplies(input: ListRepliesInput): Promise<PageResult<CommentReply>> {
    const { questionId, answerId, rootCommentId, ...query } = listRepliesInput.parse(input);
    const key = `comments:${questionId}:${answerId}`;
    const resultKey = `${key}:${rootCommentId}`;
    this.pages.checkOpen();
    const completed = this.completedReplies.read(resultKey, query);
    if (completed) return completed;
    return this.runPage(key, query.offset === 0, async (page, state, data, deadlineMs) => {
      const context: CommentState = data.comments ??= { lists: new Map(), replies: new Map() };
      const result = await this.readReplies(context, page, state, { questionId, answerId }, rootCommentId, query);
      checkDeadline(deadlineMs);
      data.finished = this.cacheCompletedComments(key, context);
      return result;
    }, () => this.completedReplies.read(resultKey, query) ?? this.empty(query, "offset_not_loaded"));
  }

  private async readReplies(
    context: CommentState, page: Page, state: PageState, ref: GetAnswerInput, rootCommentId: string, query: Required<PageQuery>,
  ): Promise<PageResult<CommentReply>> {
    const cached = context.replies.get(rootCommentId);
    if (cached) return this.readCached(cached.list.results, query, cached.stop);
    if (query.offset !== 0) return this.empty(query, "offset_not_loaded");
    let active = context.active;
    if (active?.revision !== state.revision) {
      context.active = undefined;
      context.viewingReplies = false;
      const list = new CommentList(ref, "score");
      try {
        await list.open(page, this.config.browser.responseTimeoutMs);
      } catch (error) {
        return this.empty(query, pageStop(error));
      }
      active = { list, revision: state.revision };
      context.active = active;
      context.lists.set("score", active);
    }
    const root = active.list.findRoot(rootCommentId);
    if (!root) return this.empty(query, "continuation_unavailable");
    const list = new ReplyList(root);
    let stop: PageStopReason | undefined;
    if (!list.results.end) {
      context.viewingReplies = true;
      try {
        await list.load(page, this.config.browser.responseTimeoutMs);
        if (!list.results.end) stop = "pagination_unsupported";
      } catch (error) {
        stop = pageStop(error);
      }
    }
    if (list.results.count || list.results.end || stop === "pagination_unsupported") {
      context.replies.set(rootCommentId, { list, stop });
    }
    return list.results.read(query, list.results.count >= query.offset + query.limit ? undefined : stop);
  }

  async close(): Promise<void> {
    await this.pages.close();
    this.completedSearches.clear();
    this.completedAnswers.clear();
    this.completedComments.clear();
    this.completedReplies.clear();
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
      return await this.browser.withPage(id, (page, state) => task(page, state, entry.data, deadlineMs), remainingSeconds);
    } catch (error) {
      timedOut = error instanceof ZhihuError && error.code === "request_timeout";
      throw error;
    } finally {
      const keep = pageReady && typeof key === "string" && !entry.data.finished;
      const release = this.pages.release(key, entry, keep);
      if (timedOut) void release.catch(() => undefined);
      else await beforeDeadline(release, deadlineMs);
    }
  }

  private cacheCompletedComments(key: string, context: CommentState): boolean {
    const active = context.active?.list;
    if (!active?.results.end) return false;
    const roots = active.results.read({ offset: 0, limit: active.results.count }).items;
    if (!roots.every(root => root.repliesComplete === true || context.replies.get(root.commentId)?.list.results.end)) return false;

    for (const [sort, { list }] of context.lists) {
      if (list.results.end) this.completedComments.remember(`${key}:${sort}`, list.results);
    }
    for (const root of roots) {
      if (root.repliesComplete === true && !context.replies.has(root.commentId)) {
        context.replies.set(root.commentId, { list: new ReplyList(root) });
      }
    }
    for (const [rootId, { list }] of context.replies) {
      if (list.results.end) this.completedReplies.remember(`${key}:${rootId}`, list.results);
    }
    return true;
  }

  private empty<Item>(query: Required<PageQuery>, stopReason: PageStopReason): PageResult<Item> {
    return { items: [], page: { ...query, cachedCount: 0, hasMore: null, stopReason } };
  }

  private readCached<Item>(results: Collection<Item>, query: Required<PageQuery>, stop?: PageStopReason): PageResult<Item> {
    if (results.end || results.count >= query.offset + query.limit) return results.read(query);
    if (query.offset > results.count) return results.read(query, "offset_not_loaded");
    return results.read(query, stop ?? "continuation_unavailable");
  }

  private async readList<Item>(
    entry: ListEntry<PageList<Item>>, query: Required<PageQuery>, page: Page, canContinue: boolean,
  ): Promise<PageResult<Item>> {
    const { list } = entry;
    if (!canContinue || page.isClosed() || entry.stop) return this.readCached(list.results, query, entry.stop);
    const result = await fillPage(list.results, query,
      () => list.load(page, this.config.browser.responseTimeoutMs), pageStop);
    if (["login_required", "verification_required", "access_restricted", "rate_limited"].includes(result.page.stopReason)) {
      entry.stop = result.page.stopReason;
    }
    return result;
  }
}
