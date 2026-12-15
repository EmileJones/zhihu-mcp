import type { Page, Response } from "playwright";
import { afterResponse, scrollPage, visit } from "../../browser/page.js";
import type { GetAnswerInput } from "../entity/answer.js";
import type { RootComment } from "../entity/comment.js";
import { Collection } from "../utils/pagination.js";
import { id, initialState, listPayload, record } from "../utils/parse.js";
import { rootFrom } from "./comment-parsing.js";

export class CommentList {
  readonly results = new Collection<RootComment>(item => item.commentId);
  private readonly roots = new Map<string, RootComment>();
  private readonly offsets = new Set<string>();
  private readonly path: string;

  constructor(readonly ref: GetAnswerInput, private readonly sort: "score" | "ts") {
    this.path = `/api/v4/comment_v5/answers/${ref.answerId}/root_comment`;
  }

  findRoot(commentId: string): RootComment | undefined {
    return this.roots.get(commentId);
  }

  async open(page: Page, timeout: number): Promise<void> {
    const document = await visit(page, `/question/${this.ref.questionId}/answer/${this.ref.answerId}`, timeout);
    const button = page.locator(`.AnswerItem[name="${this.ref.answerId}"] button.ContentItem-action`)
      .filter({ hasText: /条评论/ });
    if (await button.count() === 0) {
      const state = await initialState(document, timeout);
      const answer = record(record(record(state.entities).answers)[this.ref.answerId]);
      if (id(answer.id) === this.ref.answerId && (answer.commentCount ?? answer.comment_count) === 0) {
        this.results.end = true;
        return;
      }
    }
    const first = await afterResponse(page, this.path, params => this.matches(params, "score"),
      () => button.click({ timeout }), timeout);
    if (this.sort === "score") {
      await this.append(first, timeout);
      return;
    }
    const defaultBatch = await listPayload(first, timeout);
    if (defaultBatch.end && defaultBatch.data.length === 0) {
      this.results.end = true;
      return;
    }
    const sortButton = page.getByRole("button", { name: "最新", exact: true });
    const sorter = await sortButton.count() === 1 ? sortButton
      : page.getByText("最新", { exact: true }).filter({ visible: true });
    const sorted = await afterResponse(page, this.path, params => this.matches(params, "ts"),
      () => sorter.click({ timeout }), timeout);
    await this.append(sorted, timeout);
  }

  async load(page: Page, timeout: number): Promise<number> {
    const response = await afterResponse(page, this.path,
      params => this.matches(params, this.sort) && !this.offsets.has(params.get("offset") ?? ""),
      () => scrollPage(page, true), timeout);
    return this.append(response, timeout);
  }

  private matches(params: URLSearchParams, sort: "score" | "ts"): boolean {
    return (params.get("order_by") ?? "score") === sort;
  }

  private async append(response: Response, timeout: number): Promise<number> {
    const { data, end } = await listPayload(response, timeout);
    const comments = data.flatMap(row => {
      const root = rootFrom(row, this.ref.answerId);
      if (!root) return [];
      if (!this.roots.has(root.commentId)) this.roots.set(root.commentId, root);
      return [root];
    });
    this.offsets.add(new URL(response.url()).searchParams.get("offset") ?? "");
    this.results.end = end;
    return this.results.append(comments);
  }
}
