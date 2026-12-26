import type { Cookie, Page } from "playwright";
import type { PageSession, PageState } from "./browser/index.js";
import type { GetAnswerInput } from "../entity/answer.js";
import type {
  ZhihuAnswerPage, ZhihuArticlePage, ZhihuHomePage, ZhihuPage, ZhihuQuestionPage, ZhihuSearchPage, ZhihuSignInPage,
} from "./pages/page.js";
import { ZhihuError } from "../error/index.js";
import { AnswerPage } from "./pages/impl/answer-page.js";
import { ArticlePage } from "./pages/impl/article-page.js";
import { HomePage } from "./pages/impl/home-page.js";
import { QuestionPage } from "./pages/impl/question-page.js";
import { SearchPage } from "./pages/impl/search-page.js";
import { SignInPage } from "./pages/impl/sign-in-page.js";

export class ZhihuTab {
  readonly #page: Page;
  private current?: { owner: ZhihuPage; revision: number };
  private pending: Promise<unknown> = Promise.resolve();

  constructor(page: Page, private readonly state: PageState) {
    this.#page = page;
  }

  get revision(): number {
    return this.state.revision;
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
    return this.current?.owner === owner && this.current.revision === this.revision && !this.#page.isClosed();
  }

  run<T>(owner: ZhihuPage, action: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.assertCurrent(owner);
      const result = await action(this.#page);
      this.assertCurrent(owner);
      return result;
    });
  }

  // Sign-in observes redirects within the same login flow.
  runDuringSignIn<T>(owner: ZhihuSignInPage, action: (page: Page) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.assertOwner(owner);
      const result = await action(this.#page);
      this.assertOwner(owner);
      return result;
    });
  }

  readCookies(origin: string): Promise<Cookie[]> {
    return this.enqueue(() => {
      this.assertOpen();
      return this.#page.context().cookies(origin);
    });
  }

  navigate<T>(next: ZhihuPage, action: (page: Page) => Promise<T>, from?: ZhihuPage): Promise<T> {
    return this.enqueue(async () => {
      if (from) this.assertCurrent(from);
      else this.assertOpen();
      this.current = undefined;
      const result = await action(this.#page);
      this.assertOpen();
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
    this.assertOpen();
    if (this.current?.owner !== owner) throw new ZhihuError("browser_unavailable", "The Zhihu page is no longer active");
  }

  private assertOpen(): void {
    if (this.#page.isClosed()) throw new ZhihuError("browser_unavailable", "The browser tab was closed");
  }
}

export type ZhihuTabPages = Pick<ZhihuTab, "home" | "signIn" | "question" | "answer">;
export type ZhihuTabBinding = { tab?: ZhihuTabPages };

export function withZhihuTab<T>(
  session: Pick<PageSession, "withPage">, id: string, timeoutSeconds: number | undefined,
  task: (tab: ZhihuTabPages) => Promise<T>, binding: ZhihuTabBinding = {},
): Promise<T> {
  return session.withPage(id, (page, state) => task(binding.tab ??= new ZhihuTab(page, state)), timeoutSeconds);
}
