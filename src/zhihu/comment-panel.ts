import type { CommentReply, CommentSort, RootComment } from "./entity/comment.js";
import type { PageQuery, PageResult, PageStopReason } from "./entity/pagination.js";
import { Collection, emptyPage, pageStop, readCached, readPageList } from "./utils/pagination.js";

type CommentActions = {
  openRoots(sort: CommentSort): Promise<RootCommentBatch>;
  nextRoots(sort: CommentSort, offsets: ReadonlySet<string>): Promise<RootCommentBatch>;
  expandReplies(root: RootComment): Promise<ReplyBatch>;
  revision(): number;
  isActive(): boolean;
};

export type CompletedComments = {
  comments: Map<CommentSort, Collection<RootComment>>;
  replies: Map<string, Collection<CommentReply>>;
};

type PanelView =
  | { kind: "closed" }
  | { kind: "roots" | "replies"; roots: RootCommentList };

export class CommentPanel {
  private readonly lists = new Map<CommentSort, RootCommentList>();
  private readonly replies = new Map<string, ReplyList>();
  private view: PanelView = { kind: "closed" };

  async readRoots(
    sort: CommentSort, query: Required<PageQuery>, actions: CommentActions,
  ): Promise<PageResult<RootComment>> {
    let list = this.lists.get(sort);
    if (!list) {
      if (query.offset !== 0) return emptyPage(query, "offset_not_loaded");
      try {
        list = await this.openRoots(sort, actions);
      } catch (error) {
        return emptyPage(query, pageStop(error));
      }
    }
    const roots = list;
    const canContinue = this.view.kind === "roots" && this.view.roots === roots &&
      roots.revision === actions.revision() && actions.isActive();
    return readPageList(roots, query, canContinue,
      async () => roots.append(await actions.nextRoots(sort, roots.offsets)));
  }

  async readReplies(
    rootId: string, query: Required<PageQuery>, actions: CommentActions,
  ): Promise<PageResult<CommentReply>> {
    const cached = this.replies.get(rootId);
    if (cached) return readCached(cached.results, query, cached.stop);
    if (query.offset !== 0) return emptyPage(query, "offset_not_loaded");

    let roots = this.view.kind === "closed" ? undefined : this.view.roots;
    if (!roots || roots.revision !== actions.revision() || !actions.isActive()) {
      try {
        roots = await this.openRoots("score", actions);
      } catch (error) {
        return emptyPage(query, pageStop(error));
      }
    }
    const root = roots.findRoot(rootId);
    if (!root) return emptyPage(query, "continuation_unavailable");

    const list = new ReplyList(root);
    if (!list.results.end) {
      this.view = { kind: "replies", roots };
      try {
        list.append(await actions.expandReplies(root));
      } catch (error) {
        list.stop = pageStop(error);
      }
    }
    if (list.results.count || list.results.end || list.stop === "pagination_unsupported") {
      this.replies.set(rootId, list);
    }
    return list.results.read(query, list.results.count >= query.offset + query.limit ? undefined : list.stop);
  }

  completed(): CompletedComments | undefined {
    if (this.view.kind === "closed" || !this.view.roots.results.end) return undefined;
    const active = this.view.roots.results;
    const roots = active.read({ offset: 0, limit: active.count }).items;
    if (!roots.every(root => root.repliesComplete === true || this.replies.get(root.commentId)?.results.end)) return undefined;

    for (const root of roots) {
      if (root.repliesComplete === true && !this.replies.has(root.commentId)) {
        this.replies.set(root.commentId, new ReplyList(root));
      }
    }
    const comments = new Map<CommentSort, Collection<RootComment>>();
    const replies = new Map<string, Collection<CommentReply>>();
    for (const [sort, list] of this.lists) {
      if (list.results.end) comments.set(sort, list.results);
    }
    for (const [id, list] of this.replies) {
      if (list.results.end) replies.set(id, list.results);
    }
    return { comments, replies };
  }

  private async openRoots(sort: CommentSort, actions: CommentActions): Promise<RootCommentList> {
    this.view = { kind: "closed" };
    const batch = await actions.openRoots(sort);
    const list = new RootCommentList(actions.revision());
    list.append(batch);
    this.lists.set(sort, list);
    this.view = { kind: "roots", roots: list };
    return list;
  }
}

export type RootCommentBatch = {
  items: RootComment[];
  end: boolean;
  offset?: string;
};

class RootCommentList {
  readonly results = new Collection<RootComment>(item => item.commentId);
  readonly offsets = new Set<string>();
  private readonly roots = new Map<string, RootComment>();
  stop?: PageStopReason;

  constructor(readonly revision: number) {}

  findRoot(commentId: string): RootComment | undefined {
    return this.roots.get(commentId);
  }

  append({ items, end, offset }: RootCommentBatch): number {
    if (offset !== undefined) this.offsets.add(offset);
    for (const item of items) {
      if (!this.roots.has(item.commentId)) this.roots.set(item.commentId, item);
    }
    this.results.end = end;
    return this.results.append(items);
  }
}

export type ReplyBatch = {
  items: CommentReply[];
  end: boolean;
};

class ReplyList {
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
