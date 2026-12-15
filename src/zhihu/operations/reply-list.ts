import type { Page } from "playwright";
import { afterResponse, ZhihuError } from "../../browser/page.js";
import type { CommentReply, RootComment } from "../entity/comment.js";
import { Collection } from "../utils/pagination.js";
import { listPayload } from "../utils/parse.js";
import { repliesFrom } from "./comment-parsing.js";

export class ReplyList {
  readonly results = new Collection<CommentReply>(item => item.commentId);

  constructor(private readonly root: RootComment) {
    this.results.append(root.inlineReplies);
    this.results.end = root.repliesComplete === true;
  }

  async load(page: Page, timeout: number): Promise<number> {
    const rootId = this.root.commentId;
    const buttonName = /展开其他|查看全部.*条回复/;
    const byId = page.locator(`[data-comment-id="${rootId}"], [id="comment-${rootId}"], [id="${rootId}"]`)
      .getByRole("button", { name: buttonName });
    const byText = this.root.contentText
      ? page.locator(".CommentItem, .CommentItemV2, [data-comment-id]")
        .filter({ has: page.getByText(this.root.contentText, { exact: true }) })
        .getByRole("button", { name: buttonName })
      : undefined;
    const button = await byId.count() === 1 ? byId : byText;
    if (!button || await button.count() !== 1) {
      throw new ZhihuError("stalled", "Could not identify the target comment’s reply control");
    }
    const response = await afterResponse(page, `/api/v4/comment_v5/comment/${rootId}/child_comment`,
      () => true, () => button.click({ timeout }), timeout);
    const { data, end } = await listPayload(response, timeout);
    const added = this.results.append(repliesFrom(data, this.root.answerId, rootId));
    this.results.end = end;
    return added;
  }
}
