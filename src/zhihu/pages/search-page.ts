import { errors, type Response } from "playwright";
import { searchPage } from "../constant/pages.js";
import { zhihuOrigin } from "../constant/site.js";
import { afterResponse, checkPage, scrollPage } from "../utils/browser-page.js";
import type { PageQuery, PageStopReason } from "../entity/pagination.js";
import type { QuestionHit } from "../entity/question.js";
import { ZhihuError } from "../error/index.js";
import { Collection, readPageList } from "../utils/pagination.js";
import { id, parseRichText, record, text } from "../utils/parse.js";
import { questionUrl } from "../utils/urls.js";
import { listPayload, normalizePageTimeout } from "../utils/browser-response.js";
import type { WorkPage } from "../work-page.js";

export class SearchPage {
  readonly results = new Collection<QuestionHit>(item => item.questionId);
  stop?: PageStopReason;
  private searchUrl?: string;
  private searchRevision?: number;
  private readonly offsets = new Set<string>();

  constructor(private readonly work: WorkPage, readonly keyword: string) {}

  async start(timeout: number): Promise<this> {
    const { page } = this.work;
    return this.work.transition(this, async () => {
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
      this.searchRevision = this.work.revision;
      await this.append(response, timeout);
      return this;
    }).catch(error => {
      throw normalizePageTimeout(error);
    });
  }

  read(query: Required<PageQuery>, timeout: number) {
    const { page } = this.work;
    const canContinue = this.work.isCurrent(this) && this.searchUrl === page.url() &&
      this.searchRevision === this.work.revision;
    return readPageList(this, query, canContinue, async () => {
      try {
        const response = await afterResponse(page, searchPage.apiPath,
          params => this.matches(params) && !this.offsets.has(params.get("offset") ?? ""),
          () => scrollPage(page), timeout);
        return await this.append(response, timeout);
      } catch (error) {
        throw normalizePageTimeout(error);
      }
    });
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
