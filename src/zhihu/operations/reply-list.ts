import type { CommentReply, RootComment } from "../entity/comment.js";
import type { PageStopReason } from "../entity/pagination.js";
import { Collection } from "../utils/pagination.js";

export type ReplyBatch = {
  items: CommentReply[];
  end: boolean;
};

export class ReplyList {
  readonly results = new Collection<CommentReply>(item => item.commentId);
  stop?: PageStopReason;

  constructor(root: RootComment) {
    this.results.append(root.inlineReplies);
    this.results.end = root.repliesComplete === true;
  }

  append({ items, end }: ReplyBatch): void {
    this.results.append(items);
    this.results.end = end;
    if (!end) this.stop = "pagination_unsupported";
  }
}
