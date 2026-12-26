import { errors } from "playwright";
import { homepage } from "../constant/pages.js";
import { articleOrigin, zhihuOrigin } from "../constant/site.js";
import { checkPage, checkStatus, visit } from "../utils/browser-page.js";
import { HomePageTimeout, ZhihuError } from "../error/index.js";
import type { AnswerPage } from "./answer-page.js";
import { ArticlePage } from "./article-page.js";
import type { QuestionPage } from "./question-page.js";
import { normalizePageTimeout } from "../utils/browser-response.js";
import type { SearchPage } from "./search-page.js";
import { hasSessionCookie } from "./sign-in-page.js";
import type { WorkPage } from "../work-page.js";

export class HomePage {
  constructor(private readonly work: WorkPage) {}

  hasSessionCookie(): Promise<boolean> {
    return hasSessionCookie(this.work.page);
  }

  async open(timeout: number): Promise<this> {
    await this.work.transition(this, () => this.withDiagnosticTimeout(async () => {
      const response = await this.navigate(timeout);
      await checkPage(this.work.page);
      if (!response) throw new ZhihuError("unexpected_response", "Navigation returned no document response");
      checkStatus(response.status());
      if (!this.isHomepage()) throw new ZhihuError("unexpected_response", "Navigation did not open the Zhihu homepage");
    }));
    return this;
  }

  async openForManualCheck(timeout: number): Promise<number | undefined> {
    return (await this.navigate(timeout))?.status();
  }

  async openForSearch(timeout: number): Promise<this> {
    try {
      await this.work.transition(this, () => visit(this.work.page, homepage.path, timeout));
    } catch (error) {
      throw normalizePageTimeout(error);
    }
    return this;
  }

  submitSearch(keyword: string, timeout: number): Promise<SearchPage> {
    this.work.assertCurrent(this);
    return this.work.search(keyword).start(timeout);
  }

  waitForAccountMenu(timeout: number): Promise<boolean> {
    this.work.assertCurrent(this);
    return this.withDiagnosticTimeout(async () => {
      const page = this.work.page;
      await page.locator(homepage.accountMenu).first().waitFor({ state: "visible", timeout });
      await checkPage(page);
      return this.isHomepage();
    });
  }

  openFirstRecommendation(timeout: number): Promise<QuestionPage | AnswerPage | ArticlePage | undefined> {
    this.work.assertCurrent(this);
    return this.withDiagnosticTimeout(async () => {
      const page = this.work.page;
      const url = new URL(page.url());
      const firstCard = page.locator(homepage.recommendation).first();
      const title = firstCard.locator(homepage.recommendationLink).first();
      await title.waitFor({ state: "visible", timeout });
      const href = await title.getAttribute("href", { timeout });
      if (!href) return undefined;
      const target = new URL(href, url);

      if (target.origin === zhihuOrigin) {
        const match = homepage.questionOrAnswerPath.exec(target.pathname);
        if (!match) return undefined;
        const [, questionId, answerId] = match;
        const post = answerId ? this.work.answer({ questionId, answerId }) : this.work.question(questionId);
        return post.open(timeout);
      }
      if (target.origin === articleOrigin) {
        const articleId = homepage.articlePath.exec(target.pathname)?.[1];
        if (articleId) return new ArticlePage(this.work, articleId).open(timeout);
      }
    });
  }

  private navigate(timeout: number) {
    return this.work.page.goto(`${zhihuOrigin}${homepage.path}`, { waitUntil: "domcontentloaded", timeout });
  }

  private isHomepage(): boolean {
    const url = new URL(this.work.page.url());
    return url.origin === zhihuOrigin && url.pathname === homepage.path;
  }

  private async withDiagnosticTimeout<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      const page = this.work.page;
      const origin = new URL(page.url()).origin;
      if (origin === zhihuOrigin || origin === articleOrigin) await checkPage(page, origin);
      throw new HomePageTimeout(error.message, { cause: error });
    }
  }
}
