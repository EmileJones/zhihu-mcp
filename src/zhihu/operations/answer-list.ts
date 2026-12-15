import type { Page, Response } from "playwright";
import { afterResponse, checkStatus, checkPage, scrollPage, visit, ZhihuError, zhihuOrigin } from "../../browser/page.js";
import type { AnswerSummary } from "../entity/answer.js";
import { Collection } from "../utils/pagination.js";
import { id, initialState, listPayload, parseJson, record, rows, text, type RecordData } from "../utils/parse.js";
import { answerFrom } from "./answer-summary.js";

const feedsPath = (questionId: string) => `/api/v4/questions/${questionId}/feeds`;

export class AnswerList {
  readonly results = new Collection<AnswerSummary>(item => item.answerId);
  private nextUrl?: string;
  private readonly offsets = new Set<string>();
  private readonly prefetched: Response[] = [];

  constructor(private readonly questionId: string, private readonly sort: "default" | "updated") {}

  async open(page: Page, timeout: number): Promise<void> {
    const path = feedsPath(this.questionId);
    const onResponse = (response: Response) => {
      const url = new URL(response.url());
      if (url.origin === zhihuOrigin && url.pathname === path && response.request().method() === "GET" &&
          url.searchParams.get("order") !== "updated" && this.prefetched.length < 3) {
        this.prefetched.push(response);
      }
    };
    if (this.sort === "default") page.on("response", onResponse);
    try {
      const document = await visit(page, `/question/${this.questionId}`, timeout);
      if (this.sort === "updated") {
        await page.getByRole("combobox", { name: "默认排序" }).click({ timeout });
        const response = await afterResponse(page, path, params => params.get("order") === "updated",
          () => page.getByRole("option", { name: "按时间排序" }).click({ timeout }), timeout);
        await this.appendResponse(response, timeout);
        return;
      }
      const state = await initialState(document, timeout);
      const entities = record(state.entities);
      const listing = record(record(record(state.question).answers)[this.questionId]);
      if (listing.needForceLogin) throw new ZhihuError("login_required", "Zhihu requested sign-in for the answer list");
      if (!Array.isArray(listing.ids)) {
        const question = record(record(entities.questions)[this.questionId]);
        if (id(question.id) === this.questionId && question.answerCount === 0) {
          this.results.end = true;
          return;
        }
        throw new ZhihuError("unexpected_response", "The ordered answer list was missing from the document");
      }
      const answers = record(entities.answers);
      const initial = rows(listing.ids).flatMap(ref => {
        const answerId = id(ref.target);
        const answer = answerId && ref.targetType === "answer"
          ? answerFrom(record(answers[answerId]), this.questionId) : undefined;
        return answer ? [answer] : [];
      });
      this.results.append(initial);
      this.results.end = listing.isDrained === true;
      this.nextUrl = text(listing.next);
    } finally {
      page.off("response", onResponse);
    }
  }

  async load(page: Page, timeout: number): Promise<number> {
    const prefetched = this.prefetched.shift();
    if (prefetched) return this.appendResponse(prefetched, timeout);
    if (this.sort === "default" && this.nextUrl) return this.loadDefaultNext(page, timeout);
    const response = await afterResponse(page, feedsPath(this.questionId),
      params => (params.get("order") === "updated") === (this.sort === "updated") &&
        !this.offsets.has(params.get("offset") ?? ""),
      () => scrollPage(page), timeout);
    return this.appendResponse(response, timeout);
  }

  private async appendResponse(response: Response, timeout: number): Promise<number> {
    checkStatus(response.status());
    const batch = await listPayload(response, timeout);
    this.offsets.add(new URL(response.url()).searchParams.get("offset") ?? "");
    return this.append(batch.data, batch.end, text(record(batch.payload.paging).next));
  }

  private append(data: RecordData[], end: boolean, nextUrl?: string): number {
    const added = this.results.append(data.flatMap(row => {
      const answer = answerFrom(record(row.target), this.questionId);
      return answer ? [answer] : [];
    }));
    this.results.end = end;
    this.nextUrl = nextUrl;
    return added;
  }

  private async loadDefaultNext(page: Page, timeout: number): Promise<number> {
    const next = new URL(this.nextUrl!, zhihuOrigin);
    if (next.origin !== zhihuOrigin || next.pathname !== feedsPath(this.questionId)) {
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
    return this.append(rows(payload.data), paging.is_end === true, text(paging.next));
  }
}
