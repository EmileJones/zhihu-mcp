import type { Page, Response } from "playwright";
import { questionPage } from "../../constant/pages.js";
import { zhihuOrigin } from "../../constant/site.js";
import type { AnswerSort, AnswerSummary } from "../../../entity/answer.js";
import type { ZhihuHomePage, ZhihuQuestionPage } from "../page.js";
import type { PageQuery, PageResult, PageStopReason } from "../../../entity/pagination.js";
import type { QuestionDetail } from "../../../entity/question.js";
import { ZhihuError } from "../../../error/index.js";
import { afterResponse, checkPage, checkStatus, scrollPage, visit } from "../../utils/browser-page.js";
import { initialState, listPayload, normalizePageTimeout, pageStopFromBrowser } from "../../utils/browser-response.js";
import { PaginatedResults, emptyPage, readPageList } from "../../utils/pagination.js";
import { parseAnswerMetadata } from "../../utils/parse-answer-metadata.js";
import { count, id, parseJson, parseRichText, record, rows, text, type RecordData } from "../../utils/parse.js";
import { questionUrl } from "../../utils/urls.js";
import type { ZhihuTab } from "../../zhihu-tab.js";

export class QuestionPage implements ZhihuQuestionPage {
  readonly kind = "question";
  private readonly path: string;
  private readonly feedsPath: string;
  private document?: Response;
  private readonly answers = new Map<AnswerSort, { list: AnswerListState; prefetched: Response[] }>();

  constructor(
    private readonly tab: ZhihuTab,
    readonly questionId: string,
  ) {
    this.path = `/question/${questionId}`;
    this.feedsPath = `/api/v4/questions/${questionId}/feeds`;
  }

  async open(timeout: number, from?: ZhihuHomePage): Promise<this> {
    this.document = await this.tab.navigate(this, page =>
      visit(page, this.path, timeout, { waitForDocumentReload: true }), from);
    return this;
  }

  readDetail(timeout: number): Promise<QuestionDetail> {
    return this.tab.run(this, async () => {
      if (!this.document) throw new ZhihuError("unexpected_response", "The question document was not opened");
      return parseQuestionDetail(await initialState(this.document, timeout), this.questionId);
    });
  }

  async readAnswers(sort: AnswerSort, query: Required<PageQuery>, timeout: number): Promise<PageResult<AnswerSummary>> {
    let entry = this.answers.get(sort);
    if (!entry) {
      if (query.offset !== 0) return emptyPage(query, "offset_not_loaded");
      try {
        entry = await this.openAnswers(sort, timeout);
      } catch (error) {
        return emptyPage(query, pageStopFromBrowser(error));
      }
    }
    const { list, prefetched } = entry;
    const canContinue = this.tab.isCurrent(this) && list.revision === this.tab.revision;
    return readPageList(list, query, canContinue, () => this.tab.run(this, async page => {
      try {
        return list.append(await this.nextAnswers(page, sort, list, prefetched, timeout));
      } catch (error) {
        throw normalizePageTimeout(error);
      }
    }));
  }

  completedAnswers(sort: AnswerSort) {
    const results = this.answers.get(sort)?.list.results;
    return results?.end ? results : undefined;
  }

  private async openAnswers(sort: AnswerSort, timeout: number) {
    const prefetched: Response[] = [];
    const capture = (response: Response) => {
      const url = new URL(response.url());
      if (url.origin === zhihuOrigin && url.pathname === this.feedsPath && response.request().method() === "GET" &&
          url.searchParams.get("order") !== "updated" && prefetched.length < 3) {
        prefetched.push(response);
      }
    };
    const batch = await this.tab.navigate(this, async page => {
      if (sort === "default") page.on("response", capture);
      try {
        const document = await visit(page, this.path, timeout);
        if (sort === "default") return this.initialAnswers(await initialState(document, timeout));

        await page.getByRole("combobox", { name: questionPage.sortSelectorName }).click({ timeout });
        const response = await afterResponse(page, this.feedsPath, params => params.get("order") === "updated",
          () => page.getByRole("option", { name: questionPage.updatedSortName }).click({ timeout }), timeout);
        return this.answerBatch(response, timeout);
      } finally {
        if (sort === "default") page.off("response", capture);
      }
    });
    const list = new AnswerListState(this.tab.revision);
    list.append(batch);
    const entry = { list, prefetched };
    this.answers.set(sort, entry);
    return entry;
  }

  private initialAnswers(state: RecordData): AnswerBatch {
    const entities = record(state.entities);
    const listing = record(record(record(state.question).answers)[this.questionId]);
    if (listing.needForceLogin) throw new ZhihuError("login_required", "Zhihu requested sign-in for the answer list");
    if (!Array.isArray(listing.ids)) {
      const question = record(record(entities.questions)[this.questionId]);
      if (id(question.id) === this.questionId && question.answerCount === 0) return { items: [], end: true };
      throw new ZhihuError("unexpected_response", "The ordered answer list was missing from the document");
    }
    const answers = record(entities.answers);
    const items = rows(listing.ids).flatMap(ref => {
      const answerId = id(ref.target);
      const answer = answerId && ref.targetType === "answer"
        ? parseAnswerSummary(record(answers[answerId]), this.questionId) : undefined;
      return answer ? [answer] : [];
    });
    return { items, end: listing.isDrained === true, nextUrl: text(listing.next) };
  }

  private async nextAnswers(page: Page, sort: AnswerSort, list: AnswerListState, prefetched: Response[], timeout: number) {
    const buffered = prefetched.shift();
    if (buffered) return this.answerBatch(buffered, timeout);
    if (sort === "default" && list.nextUrl) return this.fetchNextAnswers(page, list.nextUrl, timeout);
    const response = await afterResponse(page, this.feedsPath,
      params => (params.get("order") === "updated") === (sort === "updated") &&
        !list.offsets.has(params.get("offset") ?? ""),
      () => scrollPage(page), timeout);
    return this.answerBatch(response, timeout);
  }

  private async answerBatch(response: Response, timeout: number): Promise<AnswerBatch> {
    checkStatus(response.status());
    const { data, end, payload } = await listPayload(response, timeout);
    const offset = new URL(response.url()).searchParams.get("offset") ?? "";
    return { items: this.answerItems(data), end, offset, nextUrl: text(record(payload.paging).next) };
  }

  private answerItems(data: RecordData[]): AnswerSummary[] {
    return data.flatMap(row => {
      const answer = parseAnswerSummary(record(row.target), this.questionId);
      return answer ? [answer] : [];
    });
  }

  private async fetchNextAnswers(page: Page, nextUrl: string, timeout: number): Promise<AnswerBatch> {
    const next = new URL(nextUrl, zhihuOrigin);
    if (next.origin !== zhihuOrigin || next.pathname !== this.feedsPath) {
      throw new ZhihuError("unexpected_response", "The next answer batch did not match the target question");
    }
    await checkPage(page);
    const response = await page.evaluate(async ({ url, timeoutMs }) => {
      try {
        const result = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
        return {
          status: result.status, type: result.type, mime: result.headers.get("content-type"),
          body: await result.text(),
        };
      } catch (error) {
        if (error instanceof DOMException && /^(TimeoutError|AbortError)$/.test(error.name)) return null;
        throw error;
      }
    }, { url: next.href, timeoutMs: timeout });
    if (!response) throw new ZhihuError("stalled", "Timed out loading more answers");
    if (response.type === "opaqueredirect") throw new ZhihuError("access_restricted", "Zhihu redirected the answer list");
    checkStatus(response.status);
    if (!response.mime?.includes("json")) {
      throw new ZhihuError("unexpected_response", "Expected a JSON answer list");
    }
    const payload = parseJson(response.body);
    const paging = record(payload.paging);
    if (paging.need_force_login) throw new ZhihuError("login_required", "Zhihu requested sign-in");
    if (!Array.isArray(payload.data)) {
      throw new ZhihuError("unexpected_response", "Zhihu response lacked an answer list");
    }
    return { items: this.answerItems(rows(payload.data)), end: paging.is_end === true, nextUrl: text(paging.next) };
  }
}

type AnswerBatch = {
  items: AnswerSummary[];
  end: boolean;
  offset?: string;
  nextUrl?: string;
};

class AnswerListState {
  readonly results = new PaginatedResults<AnswerSummary>(item => item.answerId);
  readonly offsets = new Set<string>();
  nextUrl?: string;
  stop?: PageStopReason;

  constructor(readonly revision: number) {}

  append({ items, end, offset, nextUrl }: AnswerBatch): number {
    if (offset !== undefined) this.offsets.add(offset);
    this.results.end = end;
    this.nextUrl = nextUrl;
    return this.results.append(items);
  }
}

function parseQuestionDetail(state: RecordData, questionId: string): QuestionDetail {
  const question = record(record(record(state.entities).questions)[questionId]);
  const title = text(question.title);
  const answerCount = count(question.answerCount);
  if (id(question.id) !== questionId || !title || answerCount === undefined) {
    throw new ZhihuError("unexpected_response", "The target question was missing from the document");
  }
  const detail = parseRichText(text(question.detail) ?? "");
  return {
    questionId, title, url: questionUrl(questionId),
    detailText: detail.text, detailImages: detail.images, answerCount,
  };
}

function parseAnswerSummary(raw: RecordData, questionId: string): AnswerSummary | undefined {
  const metadata = parseAnswerMetadata(raw, questionId);
  if (!metadata) return undefined;
  const excerpt = parseRichText(text(raw.excerpt) ?? "");
  return { ...metadata, excerpt: excerpt.text, excerptImages: excerpt.images };
}
