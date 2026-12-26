import type { Cookie, Page } from "playwright";
import { checkDeadline, type PageOptions, type PageSession, type PageState } from "../browser/index.js";
import type { AnswerSort, AnswerSummary, GetAnswerInput } from "../../entity/answer.js";
import type { CommentReply, CommentSort, RootComment } from "../../entity/comment.js";
import type { ListSnapshot, PageQuery, PageResult } from "../../entity/pagination.js";
import type { QuestionHit } from "../../entity/question.js";
import { ZhihuError } from "../../error/index.js";
import { inspectLogin } from "../login-diagnostics.js";
import { emptyPage, pageStop, sliceList } from "../utils/pagination.js";
import type { CommentSnapshots, ZhihuPage, ZhihuSearchPage, ZhihuSignInPage } from "./page.js";
import { AnswerPage } from "./impl/answer-page.js";
import { HomePage } from "./impl/home-page.js";
import { QuestionPage } from "./impl/question-page.js";
import { SignInPage } from "./impl/sign-in-page.js";

type TabLifecycle =
  | { status: "new" }
  | { status: "opening"; ready: Promise<string> }
  | { status: "open"; id: string }
  | { status: "closing"; done: Promise<void> }
  | { status: "closed" };

export interface TabListResult<Item> {
  result: PageResult<Item>;
  snapshot?: ListSnapshot<Item>;
}

export class ZhihuTab {
  private lifecycle: TabLifecycle = { status: "new" };
  #document?: { page: Page; state: PageState };
  private current?: { owner: ZhihuPage; revision: number };
  private pending: Promise<unknown> = Promise.resolve();
  private search?: ZhihuSearchPage;
  private question?: QuestionPage;
  private answer?: AnswerPage;
  private signIn?: SignInPage;

  constructor(
    private readonly session: PageSession,
    private readonly options?: PageOptions,
    private readonly onClose?: () => void,
  ) {}

  get status() {
    return this.lifecycle.status;
  }

  open(): Promise<string> {
    const lifecycle = this.lifecycle;
    if (lifecycle.status === "open") return Promise.resolve(lifecycle.id);
    if (lifecycle.status === "opening") return lifecycle.ready;
    if (lifecycle.status !== "new") return Promise.reject(this.unavailable());
    const ready = Promise.resolve()
      .then(() => this.session.createPage(() => this.markClosed(), this.options))
      .then(id => {
        if (this.status === "opening") this.lifecycle = { status: "open", id };
        return id;
      }, error => {
        if (this.status === "opening") this.lifecycle = { status: "closed" };
        throw error;
      });
    this.lifecycle = { status: "opening", ready };
    return ready;
  }

  close(): Promise<void> {
    const lifecycle = this.lifecycle;
    if (lifecycle.status === "closing") return lifecycle.done;
    if (lifecycle.status === "closed") return Promise.resolve();
    if (lifecycle.status === "new") {
      this.markClosed();
      return Promise.resolve();
    }
    const ready = lifecycle.status === "opening" ? lifecycle.ready : Promise.resolve(lifecycle.id);
    const done = ready.catch(() => undefined).then(async id => {
      if (id !== undefined && this.status !== "closed") {
        try {
          await this.session.closePage(id);
        } catch (error) {
          if (this.status === "closing") this.lifecycle = { status: "open", id };
          throw error;
        }
      }
      this.markClosed();
    });
    this.lifecycle = { status: "closing", done };
    return done;
  }

  checkLogin(timeout: number, deadlineMs: number) {
    return this.execute(() => inspectLogin(new HomePage(this), timeout), deadlineMs);
  }

  openSignIn(timeout: number) {
    return this.execute(() => (this.signIn ??= new SignInPage(this)).open(timeout));
  }

  readSignIn(withQr: boolean) {
    return this.execute(async () => {
      if (!this.signIn) throw this.unavailable();
      const loggedIn = await this.signIn.isLoggedIn();
      return { loggedIn, image: !loggedIn && withQr ? await this.signIn.captureQrCode() : undefined };
    });
  }

  openHomeForManualCheck(timeout: number) {
    return this.execute(() => new HomePage(this).openForManualCheck(timeout));
  }

  getQuestion(questionId: string, timeout: number, deadlineMs: number) {
    return this.execute(async () => {
      const question = await new QuestionPage(this, questionId).open(timeout);
      return question.readDetail(timeout);
    }, deadlineMs);
  }

  getAnswer(ref: GetAnswerInput, timeout: number, deadlineMs: number) {
    return this.execute(async () => {
      const answer = await new AnswerPage(this, ref).open(timeout);
      return answer.readDetail(timeout);
    }, deadlineMs);
  }

  searchQuestions(keyword: string, query: Required<PageQuery>, timeout: number, deadlineMs: number) {
    return this.execute(async (): Promise<TabListResult<QuestionHit>> => {
      if (!this.search) {
        try {
          const home = await new HomePage(this).openForSearch(timeout);
          this.search = await home.submitSearch(keyword, timeout);
        } catch (error) {
          return { result: emptyPage(query, pageStop(error)) };
        }
      }
      const search = this.search;
      return this.readList(query, next => search.read(next, timeout), () => search.snapshot());
    }, deadlineMs);
  }

  listAnswers(questionId: string, sort: AnswerSort, query: Required<PageQuery>, timeout: number, deadlineMs: number) {
    return this.execute(async (): Promise<TabListResult<AnswerSummary>> => {
      const question = this.question ??= new QuestionPage(this, questionId);
      return this.readList(query, next => question.readAnswers(sort, next, timeout), () => question.answersSnapshot(sort));
    }, deadlineMs);
  }

  listComments(ref: GetAnswerInput, sort: CommentSort, query: Required<PageQuery>, timeout: number, deadlineMs: number) {
    return this.execute(async (): Promise<{ result: PageResult<RootComment>; snapshots: CommentSnapshots }> => {
      const answer = this.answer ??= new AnswerPage(this, ref);
      const read = await this.readList(query, next => answer.readComments(sort, next, timeout),
        () => answer.commentSnapshots().comments.get(sort));
      return { result: read.result, snapshots: answer.commentSnapshots() };
    }, deadlineMs);
  }

  listCommentReplies(ref: GetAnswerInput, rootId: string, query: Required<PageQuery>, timeout: number, deadlineMs: number) {
    return this.execute(async (): Promise<{ result: PageResult<CommentReply>; snapshots: CommentSnapshots }> => {
      const answer = this.answer ??= new AnswerPage(this, ref);
      const read = await this.readList(query, next => answer.readReplies(rootId, next, timeout),
        () => answer.commentSnapshots().replies.get(rootId));
      return { result: read.result, snapshots: answer.commentSnapshots() };
    }, deadlineMs);
  }

  get revision(): number {
    return this.#document?.state.revision ?? 0;
  }

  private async execute<T>(task: () => Promise<T>, deadlineMs?: number): Promise<T> {
    const lifecycle = this.lifecycle;
    if (lifecycle.status !== "open") throw this.unavailable();
    if (deadlineMs !== undefined) checkDeadline(deadlineMs);
    const timeoutSeconds = deadlineMs === undefined ? undefined : (deadlineMs - performance.now()) / 1_000;
    return this.session.withPage(lifecycle.id, (page, state) => {
      if (this.status !== "open" || page.isClosed()) throw this.unavailable();
      this.#document = { page, state };
      return task();
    }, timeoutSeconds);
  }

  private async readList<Item>(
    query: Required<PageQuery>, read: (range: Required<PageQuery>) => Promise<PageResult<Item>>,
    snapshot: () => ListSnapshot<Item> | undefined,
  ): Promise<TabListResult<Item>> {
    const current = await read(query);
    if (query.offset === 0 || current.page.stopReason !== "offset_not_loaded") {
      return { result: current, snapshot: snapshot() };
    }

    const replay = await read({ offset: 0, limit: query.offset + query.limit });
    const loaded = snapshot();
    if (!loaded) return { result: emptyPage(query, replay.page.stopReason) };
    const reason = !loaded.end && loaded.items.length < query.offset + query.limit ? replay.page.stopReason : undefined;
    return { result: sliceList(loaded.items, loaded.end, query, reason), snapshot: loaded };
  }

  isCurrent(owner: ZhihuPage): boolean {
    return this.status === "open" && this.#document !== undefined && !this.#document.page.isClosed() &&
      this.current?.owner === owner && this.current.revision === this.revision;
  }

  run<T>(owner: ZhihuPage, action: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const page = this.requirePage();
      this.assertCurrent(owner);
      const result = await action(page);
      this.assertCurrent(owner);
      return result;
    });
  }

  // Sign-in observes redirects within the same login flow.
  runDuringSignIn<T>(owner: ZhihuSignInPage, action: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      const page = this.requirePage();
      this.assertOwner(owner);
      const result = await action(page);
      this.assertOwner(owner);
      return result;
    });
  }

  readCookies(origin: string): Promise<Cookie[]> {
    return this.enqueue(() => this.requirePage().context().cookies(origin));
  }

  navigate<T>(next: ZhihuPage, action: (page: Page) => Promise<T>, from?: ZhihuPage): Promise<T> {
    return this.enqueue(async () => {
      const page = this.requirePage();
      if (from) this.assertCurrent(from);
      this.current = undefined;
      const result = await action(page);
      this.requirePage();
      this.current = { owner: next, revision: this.revision };
      return result;
    });
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const task = this.pending.then(action);
    this.pending = task.catch(() => undefined);
    return task;
  }

  private assertCurrent(owner: ZhihuPage): void {
    if (!this.isCurrent(owner)) throw new ZhihuError("browser_unavailable", "The Zhihu page is no longer active");
  }

  private assertOwner(owner: ZhihuPage): void {
    this.requirePage();
    if (this.current?.owner !== owner) throw new ZhihuError("browser_unavailable", "The Zhihu page is no longer active");
  }

  private requirePage(): Page {
    const page = this.#document?.page;
    if (this.status !== "open" || !page || page.isClosed()) throw this.unavailable();
    return page;
  }

  private markClosed(): void {
    if (this.status === "closed") return;
    this.lifecycle = { status: "closed" };
    this.current = undefined;
    this.#document = undefined;
    this.search = undefined;
    this.question = undefined;
    this.answer = undefined;
    this.signIn = undefined;
    this.onClose?.();
  }

  private unavailable(): ZhihuError {
    return new ZhihuError("browser_unavailable", "The Zhihu tab is not open");
  }
}
