import type { ListCommentsInput, RootComment } from "../entity/comment.js";
import type { PageStopReason } from "../entity/pagination.js";
import { Collection } from "../utils/pagination.js";

export type CommentSort = NonNullable<ListCommentsInput["sort"]>;

export type RootBatch = {
  items: RootComment[];
  end: boolean;
  offset?: string;
};

export class CommentList {
  readonly results = new Collection<RootComment>(item => item.commentId);
  readonly offsets = new Set<string>();
  private readonly roots = new Map<string, RootComment>();
  stop?: PageStopReason;

  constructor(readonly revision: number) {}

  findRoot(commentId: string): RootComment | undefined {
    return this.roots.get(commentId);
  }

  append({ items, end, offset }: RootBatch): number {
    if (offset !== undefined) this.offsets.add(offset);
    for (const item of items) {
      if (!this.roots.has(item.commentId)) this.roots.set(item.commentId, item);
    }
    this.results.end = end;
    return this.results.append(items);
  }
}
