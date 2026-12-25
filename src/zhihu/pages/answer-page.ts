import type { Response } from "playwright";
import { afterResponse, scrollPage, visit } from "../../browser/page.js";
import type { AnswerDetail, GetAnswerInput } from "../entity/answer.js";
import type { CommentReply, RootComment } from "../entity/comment.js";
import type { PageQuery, PageResult } from "../entity/pagination.js";
import { ZhihuError } from "../error.js";
import { parseAnswerDetail } from "../operations/answer-detail.js";
import type { CommentSort, RootBatch } from "../operations/comment-list.js";
import { CommentPanel } from "../operations/comment-panel.js";
import { repliesFrom, rootFrom } from "../operations/comment-parsing.js";
import type { ReplyBatch } from "../operations/reply-list.js";
import { id, record } from "../utils/parse.js";
import { initialState, listPayload, normalizePageTimeout } from "./response.js";
import type { WorkPage } from "./work-page.js";

export class AnswerPage {
  private readonly path: string;
  private readonly rootPath: string;
  private document?: Response;
  private readonly comments = new CommentPanel();

  constructor(private readonly work: WorkPage, readonly ref: GetAnswerInput) {
    this.path = `/question/${ref.questionId}/answer/${ref.answerId}`;
    this.rootPath = `/api/v4/comment_v5/answers/${ref.answerId}/root_comment`;
  }

  async open(timeout: number): Promise<this> {
    this.document = await this.work.transition(this, () =>
      visit(this.work.page, this.path, timeout, { waitForDocumentReload: true }));
    return this;
  }

  async readDetail(timeout: number): Promise<AnswerDetail> {
    this.work.assertCurrent(this);
    if (!this.document) throw new ZhihuError("unexpected_response", "The answer document was not opened");
    return parseAnswerDetail(await initialState(this.document, timeout), this.ref);
  }

  readComments(sort: CommentSort, query: Required<PageQuery>, timeout: number): Promise<PageResult<RootComment>> {
    return this.comments.readRoots(sort, query, this.commentActions(timeout));
  }

  readReplies(rootId: string, query: Required<PageQuery>, timeout: number): Promise<PageResult<CommentReply>> {
    return this.comments.readReplies(rootId, query, this.commentActions(timeout));
  }

  completedComments() {
    return this.comments.completed();
  }

  private commentActions(timeout: number) {
    return {
      openRoots: (sort: CommentSort) => this.commentAction(() => this.openRoots(sort, timeout)),
      nextRoots: (sort: CommentSort, offsets: ReadonlySet<string>) =>
        this.commentAction(() => this.nextRoots(sort, offsets, timeout)),
      expandReplies: (root: RootComment) => this.commentAction(() => this.expandReplies(root, timeout)),
      revision: () => this.work.revision,
      isActive: () => this.work.isCurrent(this),
    };
  }

  private async commentAction<Result>(action: () => Promise<Result>): Promise<Result> {
    try {
      return await action();
    } catch (error) {
      throw normalizePageTimeout(error);
    }
  }

  private async openRoots(sort: CommentSort, timeout: number): Promise<RootBatch> {
    return this.work.transition(this, async () => {
      const page = this.work.page;
      const document = await visit(page, this.path, timeout);
      const button = page.locator(`.AnswerItem[name="${this.ref.answerId}"] button.ContentItem-action`)
        .filter({ hasText: /条评论/ });
      if (await button.count() === 0) {
        const state = await initialState(document, timeout);
        const answer = record(record(record(state.entities).answers)[this.ref.answerId]);
        if (id(answer.id) === this.ref.answerId && (answer.commentCount ?? answer.comment_count) === 0) {
          return { items: [], end: true };
        }
      }
      const first = await afterResponse(page, this.rootPath, params => this.matchesSort(params, "score"),
        () => button.click({ timeout }), timeout);
      if (sort === "score") return this.rootBatch(first, timeout);

      const defaultBatch = await listPayload(first, timeout);
      if (defaultBatch.end && defaultBatch.data.length === 0) return { items: [], end: true };
      const sortButton = page.getByRole("button", { name: "最新", exact: true });
      const sorter = await sortButton.count() === 1 ? sortButton
        : page.getByText("最新", { exact: true }).filter({ visible: true });
      const sorted = await afterResponse(page, this.rootPath, params => this.matchesSort(params, "ts"),
        () => sorter.click({ timeout }), timeout);
      return this.rootBatch(sorted, timeout);
    });
  }

  private async nextRoots(sort: CommentSort, offsets: ReadonlySet<string>, timeout: number): Promise<RootBatch> {
    this.work.assertCurrent(this);
    const page = this.work.page;
    const response = await afterResponse(page, this.rootPath,
      params => this.matchesSort(params, sort) && !offsets.has(params.get("offset") ?? ""),
      () => scrollPage(page, true), timeout);
    return this.rootBatch(response, timeout);
  }

  private matchesSort(params: URLSearchParams, sort: CommentSort): boolean {
    return (params.get("order_by") ?? "score") === sort;
  }

  private async rootBatch(response: Response, timeout: number): Promise<RootBatch> {
    const { data, end } = await listPayload(response, timeout);
    const items = data.flatMap(row => {
      const root = rootFrom(row, this.ref);
      return root ? [root] : [];
    });
    return { items, end, offset: new URL(response.url()).searchParams.get("offset") ?? "" };
  }

  private async expandReplies(root: RootComment, timeout: number): Promise<ReplyBatch> {
    this.work.assertCurrent(this);
    const page = this.work.page;
    const rootId = root.commentId;
    const buttonName = /展开其他|查看全部.*条回复/;
    const byId = page.locator(`[data-comment-id="${rootId}"], [id="comment-${rootId}"], [id="${rootId}"]`)
      .getByRole("button", { name: buttonName });
    const byText = root.contentText
      ? page.locator(".CommentItem, .CommentItemV2, [data-comment-id]")
        .filter({ has: page.getByText(root.contentText, { exact: true }) })
        .getByRole("button", { name: buttonName })
      : undefined;
    const button = await byId.count() === 1 ? byId : byText;
    if (!button || await button.count() !== 1) {
      throw new ZhihuError("stalled", "Could not identify the target comment’s reply control");
    }
    const response = await afterResponse(page, `/api/v4/comment_v5/comment/${rootId}/child_comment`,
      () => true, () => button.click({ timeout }), timeout);
    const { data, end } = await listPayload(response, timeout);
    return { items: repliesFrom(data, root, rootId), end };
  }
}
