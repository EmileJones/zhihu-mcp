import type { Page } from "playwright";
import type { PageSession, PageState } from "./browser/index.js";
import type { GetAnswerInput } from "./entity/answer.js";
import { ZhihuError } from "./error/index.js";
import { AnswerPage } from "./pages/answer-page.js";
import type { ArticlePage } from "./pages/article-page.js";
import { HomePage } from "./pages/home-page.js";
import { QuestionPage } from "./pages/question-page.js";
import { SearchPage } from "./pages/search-page.js";
import { SignInPage } from "./pages/sign-in-page.js";

type WorkPageObject = HomePage | SearchPage | QuestionPage | AnswerPage | ArticlePage | SignInPage;

export class WorkPage {
  private current?: { owner: WorkPageObject; revision: number };

  constructor(readonly page: Page, private readonly state: PageState) {}

  get revision(): number {
    return this.state.revision;
  }

  home(): HomePage {
    const owner = this.current?.owner;
    return owner instanceof HomePage && this.isCurrent(owner) ? owner : new HomePage(this);
  }

  signIn(): SignInPage {
    return this.current?.owner instanceof SignInPage ? this.current.owner : new SignInPage(this);
  }

  search(keyword: string): SearchPage {
    return new SearchPage(this, keyword);
  }

  question(questionId: string): QuestionPage {
    return new QuestionPage(this, questionId);
  }

  answer(ref: GetAnswerInput): AnswerPage {
    return new AnswerPage(this, ref);
  }

  isCurrent(owner: WorkPageObject): boolean {
    return this.current?.owner === owner && this.current.revision === this.revision && !this.page.isClosed();
  }

  assertCurrent(owner: WorkPageObject): void {
    if (!this.isCurrent(owner)) throw new ZhihuError("browser_unavailable", "The work page is no longer active");
  }

  async transition<T>(next: WorkPageObject, action: () => Promise<T>): Promise<T> {
    this.current = undefined;
    const result = await action();
    if (this.page.isClosed()) throw new ZhihuError("browser_unavailable", "The work page was closed");
    this.current = { owner: next, revision: this.revision };
    return result;
  }
}

export type ZhihuWorkPage = Pick<WorkPage, "home" | "signIn" | "question" | "answer">;

export function withZhihuPage<T>(
  session: Pick<PageSession, "withPage">, id: string, timeoutSeconds: number | undefined,
  task: (work: ZhihuWorkPage) => Promise<T>, binding: { work?: ZhihuWorkPage } = {},
): Promise<T> {
  return session.withPage(id, (page, state) => task(binding.work ??= new WorkPage(page, state)), timeoutSeconds);
}
