import type { CommentReply, RootComment } from "../entity/comment.js";
import { pageStop, type PageQuery, type PageResult } from "../entity/pagination.js";
import { emptyPage, readCached, readPageList, type Collection } from "../utils/pagination.js";
import { CommentList, type CommentSort, type RootBatch } from "./comment-list.js";
import { ReplyList, type ReplyBatch } from "./reply-list.js";

type CommentActions = {
  openRoots(sort: CommentSort): Promise<RootBatch>;
  nextRoots(sort: CommentSort, offsets: ReadonlySet<string>): Promise<RootBatch>;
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
  | { kind: "roots" | "replies"; roots: CommentList };

export class CommentPanel {
  private readonly lists = new Map<CommentSort, CommentList>();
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

  private async openRoots(sort: CommentSort, actions: CommentActions): Promise<CommentList> {
    this.view = { kind: "closed" };
    const batch = await actions.openRoots(sort);
    const list = new CommentList(actions.revision());
    list.append(batch);
    this.lists.set(sort, list);
    this.view = { kind: "roots", roots: list };
    return list;
  }
}
