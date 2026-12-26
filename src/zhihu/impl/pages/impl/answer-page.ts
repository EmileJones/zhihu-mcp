import type { Response } from "playwright";
import { CommentPanelState, type ReplyBatch, type RootCommentBatch } from "../../comment-panel-state.js";
import { answerPage } from "../../constant/pages.js";
import type { AnswerDetail, GetAnswerInput } from "../../../entity/answer.js";
import type { CommentReply, CommentSort, RootComment } from "../../../entity/comment.js";
import type { ZhihuAnswerPage, ZhihuHomePage } from "../page.js";
import type { PageQuery, PageResult } from "../../../entity/pagination.js";
import { ZhihuError } from "../../../error/index.js";
import { afterResponse, scrollPage, visit } from "../../utils/browser-page.js";
import { initialState, listPayload, normalizePageTimeout } from "../../utils/browser-response.js";
import { PaginatedResults } from "../../utils/pagination.js";
import { parseAnswerMetadata } from "../../utils/parse-answer-metadata.js";
import { count, date, id, parseRichText, record, rows, text, type RecordData } from "../../utils/parse.js";
import { answerUrl } from "../../utils/urls.js";
import type { ZhihuTab } from "../../zhihu-tab.js";

export class AnswerPage implements ZhihuAnswerPage {
  readonly kind = "answer";
  private readonly path: string;
  private readonly rootPath: string;
  private document?: Response;
  private readonly comments = new CommentPanelState();

  constructor(
    private readonly tab: ZhihuTab,
    readonly ref: GetAnswerInput,
  ) {
    this.path = `/question/${ref.questionId}/answer/${ref.answerId}`;
    this.rootPath = `/api/v4/comment_v5/answers/${ref.answerId}/root_comment`;
  }

  async open(timeout: number, from?: ZhihuHomePage): Promise<this> {
    this.document = await this.tab.navigate(this, page =>
      visit(page, this.path, timeout, { waitForDocumentReload: true }), from);
    return this;
  }

  readDetail(timeout: number): Promise<AnswerDetail> {
    return this.tab.run(this, async () => {
      if (!this.document) throw new ZhihuError("unexpected_response", "The answer document was not opened");
      return parseAnswerDetail(await initialState(this.document, timeout), this.ref);
    });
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
      revision: () => this.tab.revision,
      isActive: () => this.tab.isCurrent(this),
    };
  }

  private async commentAction<Result>(action: () => Promise<Result>): Promise<Result> {
    try {
      return await action();
    } catch (error) {
      throw normalizePageTimeout(error);
    }
  }

  private async openRoots(sort: CommentSort, timeout: number): Promise<RootCommentBatch> {
    return this.tab.navigate(this, async page => {
      const document = await visit(page, this.path, timeout);
      const button = page.locator(`.AnswerItem[name="${this.ref.answerId}"] button.ContentItem-action`)
        .filter({ hasText: answerPage.commentButtonText });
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
      const sortButton = page.getByRole("button", { name: answerPage.latestSortName, exact: true });
      const sorter = await sortButton.count() === 1 ? sortButton
        : page.getByText(answerPage.latestSortName, { exact: true }).filter({ visible: true });
      const sorted = await afterResponse(page, this.rootPath, params => this.matchesSort(params, "ts"),
        () => sorter.click({ timeout }), timeout);
      return this.rootBatch(sorted, timeout);
    });
  }

  private nextRoots(sort: CommentSort, offsets: ReadonlySet<string>, timeout: number): Promise<RootCommentBatch> {
    return this.tab.run(this, async page => {
      const response = await afterResponse(page, this.rootPath,
        params => this.matchesSort(params, sort) && !offsets.has(params.get("offset") ?? ""),
        () => scrollPage(page, true), timeout);
      return this.rootBatch(response, timeout);
    });
  }

  private matchesSort(params: URLSearchParams, sort: CommentSort): boolean {
    return (params.get("order_by") ?? "score") === sort;
  }

  private async rootBatch(response: Response, timeout: number): Promise<RootCommentBatch> {
    const { data, end } = await listPayload(response, timeout);
    const items = data.flatMap(row => {
      const root = parseRootComment(row, this.ref);
      return root ? [root] : [];
    });
    return { items, end, offset: new URL(response.url()).searchParams.get("offset") ?? "" };
  }

  private expandReplies(root: RootComment, timeout: number): Promise<ReplyBatch> {
    return this.tab.run(this, async page => {
      const rootId = root.commentId;
      const buttonName = answerPage.expandRepliesName;
      const byId = page.locator(`[data-comment-id="${rootId}"], [id="comment-${rootId}"], [id="${rootId}"]`)
        .getByRole("button", { name: buttonName });
      const byText = root.contentText
        ? page.locator(answerPage.commentItem)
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
      return { items: parseCommentReplies(data, root, rootId), end };
    });
  }
}

function parseAnswerDetail(state: RecordData, ref: GetAnswerInput): AnswerDetail {
  const raw = record(record(record(state.entities).answers)[ref.answerId]);
  const metadata = parseAnswerMetadata(raw, ref.questionId);
  const contentHtml = text(raw.content);
  if (metadata?.answerId !== ref.answerId || !contentHtml?.trim()) {
    throw new ZhihuError("unexpected_response", "The target answer body was missing from the document");
  }
  const truncated = raw.contentNeedTruncated ?? raw.content_need_truncated;
  const content = parseRichText(contentHtml);
  return {
    ...metadata, contentText: content.text, images: content.images,
    contentComplete: typeof truncated === "boolean" ? !truncated : null,
    incompleteReason: truncated === true ? "truncated" : undefined,
    source: "ssr",
  };
}

type CommentSource = Pick<CommentReply, "answerId" | "url">;

function commentFrom(raw: RecordData, { answerId, url }: CommentSource, rootId: string): CommentReply | undefined {
  const commentId = id(raw.id);
  const declaredRoot = id(raw.reply_root_comment_id);
  if (!commentId || (declaredRoot && declaredRoot !== "0" && declaredRoot !== rootId)) return undefined;
  const contentHtml = text(raw.content);
  const { text: contentText, images } = parseRichText(contentHtml ?? "");
  const author = record(raw.author);
  const replyTo = id(raw.reply_comment_id);
  return {
    commentId, answerId, url, rootCommentId: rootId,
    replyToCommentId: replyTo && replyTo !== "0" ? replyTo : null,
    contentText, images, authorName: text(record(author.member).name ?? author.name),
    createdAt: date(raw.created_time), likeCount: count(raw.like_count),
    contentStatus: raw.is_deleted === true || raw.is_delete === true ? "deleted"
      : raw.is_folded === true || raw.is_fold === true ? "folded"
      : contentHtml === undefined ? "unavailable" : contentText ? "available" : "empty",
  };
}

function parseRootComment(raw: RecordData, { questionId, answerId }: GetAnswerInput): RootComment | undefined {
  const rootId = id(raw.id);
  if (!rootId) return undefined;
  const source = { answerId, url: answerUrl(questionId, answerId) };
  const root = commentFrom(raw, source, rootId);
  if (!root) return undefined;
  const replies = new PaginatedResults<CommentReply>(item => item.commentId);
  replies.append(parseCommentReplies(rows(raw.child_comments), source, rootId));
  const childCommentCount = count(raw.child_comment_count) ?? null;
  return {
    ...root, childCommentCount,
    inlineReplies: replies.read({ offset: 0, limit: replies.count }).items,
    repliesComplete: childCommentCount === null ? null : replies.count >= childCommentCount,
  };
}

function parseCommentReplies(data: RecordData[], source: CommentSource, rootId: string): CommentReply[] {
  return data.flatMap(row => {
    const reply = commentFrom(row, source, rootId);
    return reply && reply.commentId !== rootId ? [reply] : [];
  });
}
