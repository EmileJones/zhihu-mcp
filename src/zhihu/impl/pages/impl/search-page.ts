import { errors, type Response } from "playwright";
import { searchPage } from "../../constant/pages.js";
import { zhihuOrigin } from "../../constant/site.js";
import { afterResponse, checkPage, scrollPage } from "../../utils/browser-page.js";
import type { ZhihuHomePage, ZhihuSearchPage } from "../page.js";
import type { PageQuery, PageStopReason } from "../../../entity/pagination.js";
import type { QuestionHit } from "../../../entity/question.js";
import { ZhihuError } from "../../../error/index.js";
import { PaginatedResults, readPageList } from "../../utils/pagination.js";
import { id, parseRichText, record, text } from "../../utils/parse.js";
import { questionUrl } from "../../utils/urls.js";
import { listPayload, normalizePageTimeout } from "../../utils/browser-response.js";
import type { ZhihuTab } from "../../zhihu-tab.js";

export class SearchPage implements ZhihuSearchPage {
  readonly kind = "search";
  readonly results = new PaginatedResults<QuestionHit>(item => item.questionId);
  stop?: PageStopReason;
  private searchUrl?: string;
  private readonly offsets = new Set<string>();

  constructor(private readonly tab: ZhihuTab, private readonly from: ZhihuHomePage, readonly keyword: string) {}

  open(timeout: number): Promise<this> {
    return this.tab.navigate(this, async page => {
      const input = page.locator(searchPage.input).first();
      const response = await afterResponse(page, searchPage.apiPath, params => this.matches(params), async () => {
        await input.fill(this.keyword, { timeout });
        await input.press("Enter", { timeout });
      }, timeout);
      await page.waitForURL(url => url.origin === zhihuOrigin && url.pathname === searchPage.path &&
        url.searchParams.get("q") === this.keyword, { timeout }).catch(async error => {
        await checkPage(page);
        if (error instanceof errors.TimeoutError) {
          throw new ZhihuError("stalled", "Search page did not finish navigating");
        }
        throw error;
      });
      this.searchUrl = page.url();
      await this.append(response, timeout);
      return this;
    }, this.from).catch(error => {
      throw normalizePageTimeout(error);
    });
  }

  read(query: Required<PageQuery>, timeout: number) {
    return readPageList(this, query, this.tab.isCurrent(this), () => this.tab.run(this, async page => {
      if (this.searchUrl !== page.url()) throw new ZhihuError("browser_unavailable", "The search page is no longer active");
      try {
        const response = await afterResponse(page, searchPage.apiPath,
          params => this.matches(params) && !this.offsets.has(params.get("offset") ?? ""),
          () => scrollPage(page), timeout);
        return await this.append(response, timeout);
      } catch (error) {
        throw normalizePageTimeout(error);
      }
    }));
  }

  completedResults() {
    return this.results.end ? this.results : undefined;
  }

  private matches(params: URLSearchParams): boolean {
    return params.get("q") === this.keyword;
  }

  private async append(response: Response, timeout: number): Promise<number> {
    const { data, end } = await listPayload(response, timeout);
    this.offsets.add(new URL(response.url()).searchParams.get("offset") ?? "");
    const incoming = data.flatMap(row => {
      if (row.type !== "search_result") return [];
      const object = record(row.object);
      const question = object.type === "answer" ? record(object.question) : object;
      const questionId = id(question.id);
      const title = text(question.title) || text(question.name);
      if (!questionId || !title || (object.type !== "question" && object.type !== "answer")) return [];
      const answerId = object.type === "answer" ? id(object.id) : undefined;
      const parsedTitle = parseRichText(title);
      const excerpt = text(object.excerpt);
      const parsedExcerpt = parseRichText(excerpt ?? "");
      return [{
        questionId, url: questionUrl(questionId), title: parsedTitle.text, titleImages: parsedTitle.images,
        excerpt: excerpt === undefined ? undefined : parsedExcerpt.text, excerptImages: parsedExcerpt.images,
        matchedAnswerIds: answerId ? [answerId] : [],
      }];
    });
    this.results.end = end;
    return this.results.append(incoming, (current, next) => ({
      ...current,
      matchedAnswerIds: [...new Set([...current.matchedAnswerIds, ...next.matchedAnswerIds])],
    }));
  }
}
