import { errors, type Page } from "playwright";
import { homepage } from "../../constant/pages.js";
import { articleOrigin, zhihuOrigin } from "../../constant/site.js";
import type { ZhihuAnswerPage, ZhihuArticlePage, ZhihuHomePage, ZhihuQuestionPage, ZhihuSearchPage } from "../page.js";
import { HomePageTimeoutError, ZhihuError } from "../../../error/index.js";
import { checkPage, checkStatus, hasSessionCookie, visit } from "../../utils/browser-page.js";
import { normalizePageTimeout } from "../../utils/browser-response.js";
import type { ZhihuTab } from "../zhihu-tab.js";

import { AnswerPage } from "./answer-page.js";
import { ArticlePage } from "./article-page.js";
import { QuestionPage } from "./question-page.js";
import { SearchPage } from "./search-page.js";

export class HomePage implements ZhihuHomePage {
  readonly kind = "home";

  constructor(private readonly tab: ZhihuTab) {}

  async hasSessionCookie(): Promise<boolean> {
    return hasSessionCookie(await this.tab.readCookies(zhihuOrigin));
  }

  async open(timeout: number): Promise<this> {
    await this.tab.navigate(this, page => this.withDiagnosticTimeout(page, async () => {
      const response = await this.navigate(page, timeout);
      await checkPage(page);
      if (!response) throw new ZhihuError("unexpected_response", "Navigation returned no document response");
      checkStatus(response.status());
      if (!this.isHomepage(page)) throw new ZhihuError("unexpected_response", "Navigation did not open the Zhihu homepage");
    }));
    return this;
  }

  openForManualCheck(timeout: number): Promise<number | undefined> {
    return this.tab.navigate(this, async page => (await this.navigate(page, timeout))?.status());
  }

  async openForSearch(timeout: number): Promise<this> {
    try {
      await this.tab.navigate(this, page => visit(page, homepage.path, timeout));
    } catch (error) {
      throw normalizePageTimeout(error);
    }
    return this;
  }

  submitSearch(keyword: string, timeout: number): Promise<ZhihuSearchPage> {
    return new SearchPage(this.tab, this, keyword).open(timeout);
  }

  waitForAccountMenu(timeout: number): Promise<boolean> {
    return this.tab.run(this, page => this.withDiagnosticTimeout(page, async () => {
      await page.locator(homepage.accountMenu).first().waitFor({ state: "visible", timeout });
      await checkPage(page);
      return this.isHomepage(page);
    }));
  }

  async openFirstRecommendation(timeout: number): Promise<ZhihuQuestionPage | ZhihuAnswerPage | ZhihuArticlePage | undefined> {
    const target = await this.tab.run(this, page => this.withDiagnosticTimeout(page, async () => {
      const firstCard = page.locator(homepage.recommendation).first();
      const title = firstCard.locator(homepage.recommendationLink).first();
      await title.waitFor({ state: "visible", timeout });
      const href = await title.getAttribute("href", { timeout });
      return href ? new URL(href, page.url()) : undefined;
    }));
    if (target?.origin === zhihuOrigin) {
      const match = homepage.questionOrAnswerPath.exec(target.pathname);
      if (!match) return undefined;
      const [, questionId, answerId] = match;
      const post = answerId ? new AnswerPage(this.tab, { questionId, answerId }) : new QuestionPage(this.tab, questionId);
      return post.open(timeout, this);
    }
    if (target?.origin === articleOrigin) {
      const articleId = homepage.articlePath.exec(target.pathname)?.[1];
      if (articleId) return new ArticlePage(this.tab, articleId).open(timeout, this);
    }
  }

  private navigate(page: Page, timeout: number) {
    return page.goto(`${zhihuOrigin}${homepage.path}`, { waitUntil: "domcontentloaded", timeout });
  }

  private isHomepage(page: Page): boolean {
    const url = new URL(page.url());
    return url.origin === zhihuOrigin && url.pathname === homepage.path;
  }

  private async withDiagnosticTimeout<T>(page: Page, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      const origin = new URL(page.url()).origin;
      if (origin === zhihuOrigin || origin === articleOrigin) await checkPage(page, origin);
      throw new HomePageTimeoutError(error.message, { cause: error });
    }
  }
}
