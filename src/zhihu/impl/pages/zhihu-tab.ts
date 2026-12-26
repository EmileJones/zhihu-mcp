import type { Cookie, Page } from "playwright";
import type { PageOptions, PageSession, PageState } from "../browser/index.js";
import type { GetAnswerInput } from "../../entity/answer.js";
import type {
  ZhihuAnswerPage, ZhihuArticlePage, ZhihuHomePage, ZhihuPage, ZhihuQuestionPage, ZhihuSearchPage, ZhihuSignInPage,
} from "./page.js";
import { ZhihuError } from "../../error/index.js";
import { AnswerPage } from "./impl/answer-page.js";
import { ArticlePage } from "./impl/article-page.js";
import { HomePage } from "./impl/home-page.js";
import { QuestionPage } from "./impl/question-page.js";
import { SearchPage } from "./impl/search-page.js";
import { SignInPage } from "./impl/sign-in-page.js";

type TabLifecycle =
  | { status: "new" }
  | { status: "opening"; ready: Promise<string> }
  | { status: "open"; id: string }
  | { status: "closing"; done: Promise<void> }
  | { status: "closed" };

export class ZhihuTab {
  private lifecycle: TabLifecycle = { status: "new" };
  #document?: { page: Page; state: PageState };
  private current?: { owner: ZhihuPage; revision: number };
  private pending: Promise<unknown> = Promise.resolve();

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

  async execute<T>(task: (tab: ZhihuTabPages) => Promise<T>, timeoutSeconds?: number): Promise<T> {
    const lifecycle = this.lifecycle;
    if (lifecycle.status !== "open") throw this.unavailable();
    return this.session.withPage(lifecycle.id, (page, state) => {
      if (this.status !== "open" || page.isClosed()) throw this.unavailable();
      this.#document = { page, state };
      return task(this);
    }, timeoutSeconds);
  }

  get revision(): number {
    return this.#document?.state.revision ?? 0;
  }

  home(): ZhihuHomePage {
    const owner = this.current?.owner;
    return owner instanceof HomePage && this.isCurrent(owner) ? owner : new HomePage(this);
  }

  signIn(): ZhihuSignInPage {
    const owner = this.current?.owner;
    return owner instanceof SignInPage ? owner : new SignInPage(this);
  }

  search(from: ZhihuHomePage, keyword: string): ZhihuSearchPage {
    return new SearchPage(this, from, keyword);
  }

  question(questionId: string): ZhihuQuestionPage {
    return new QuestionPage(this, questionId);
  }

  answer(ref: GetAnswerInput): ZhihuAnswerPage {
    return new AnswerPage(this, ref);
  }

  article(articleId: string): ZhihuArticlePage {
    return new ArticlePage(this, articleId);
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
    this.onClose?.();
  }

  private unavailable(): ZhihuError {
    return new ZhihuError("browser_unavailable", "The Zhihu tab is not open");
  }
}

export type ZhihuTabPages = Pick<ZhihuTab, "home" | "signIn" | "question" | "answer">;
