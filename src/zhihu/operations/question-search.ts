import { errors, type Page, type Response } from "playwright";
import { afterResponse, checkPage, scrollPage, visit, ZhihuError, zhihuOrigin } from "../../browser/page.js";
import type { PageState } from "../../browser/session.js";
import { pageStop, type PageQuery, type PageStopReason } from "../entity/pagination.js";
import type { QuestionHit } from "../entity/question.js";
import { Collection, fillPage } from "../utils/pagination.js";
import { id, listPayload, parseRichText, record, text } from "../utils/parse.js";
import { questionUrl } from "../utils/urls.js";

const searchPath = "/api/v4/search_v3";

export class QuestionSearch {
  readonly results = new Collection<QuestionHit>(item => item.questionId);
  private ready = false;
  private searchUrl?: string;
  private searchGeneration = 0;
  private readonly offsets = new Set<string>();
  private restriction?: PageStopReason;

  constructor(readonly keyword: string) {}

  async read(page: Page, state: PageState, query: Required<PageQuery>, timeout: number) {
    if (!this.ready) {
      if (query.offset !== 0) return this.results.read(query, "offset_not_loaded");
      try {
        await visit(page, "/", timeout);
        const input = page.locator('input[role="combobox"]:visible').first();
        const response = await afterResponse(page, searchPath, params => this.matches(params), async () => {
          await input.fill(this.keyword, { timeout });
          await input.press("Enter", { timeout });
        }, timeout);
        await page.waitForURL(url => url.origin === zhihuOrigin && url.pathname === "/search" &&
          url.searchParams.get("q") === this.keyword, { timeout }).catch(async error => {
          await checkPage(page);
          if (error instanceof errors.TimeoutError) {
            throw new ZhihuError("stalled", "Search page did not finish navigating");
          }
          throw error;
        });
        this.searchUrl = page.url();
        this.searchGeneration = state.revision;
        await this.append(response, timeout);
        this.ready = true;
      } catch (error) {
        return this.results.read(query, pageStop(error));
      }
    }
    if (this.results.end || this.results.count >= query.offset + query.limit) return this.results.read(query);
    if (query.offset > this.results.count) return this.results.read(query, "offset_not_loaded");
    if (this.restriction) return this.results.read(query, this.restriction);
    if (page.isClosed() || this.searchUrl !== page.url() || this.searchGeneration !== state.revision) {
      return this.results.read(query, "continuation_unavailable");
    }
    return fillPage(this.results, query, async () => {
      const response = await afterResponse(page, searchPath,
        params => this.matches(params) && !this.offsets.has(params.get("offset") ?? ""),
        () => scrollPage(page), timeout);
      return this.append(response, timeout);
    }, error => {
      const reason = pageStop(error);
      if (["login_required", "verification_required", "access_restricted", "rate_limited"].includes(reason)) {
        this.restriction = reason;
      }
      return reason;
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
