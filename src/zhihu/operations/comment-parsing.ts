import type { CommentReply, RootComment } from "../entity/comment.js";
import { Collection } from "../utils/pagination.js";
import { count, date, htmlToText, id, record, rows, text, type RecordData } from "../utils/parse.js";

function commentFrom(raw: RecordData, answerId: string, rootId: string): CommentReply | undefined {
  const commentId = id(raw.id);
  const declaredRoot = id(raw.reply_root_comment_id);
  if (!commentId || (declaredRoot && declaredRoot !== "0" && declaredRoot !== rootId)) return undefined;
  const contentHtml = text(raw.content);
  const contentText = htmlToText(contentHtml ?? "");
  const author = record(raw.author);
  const replyTo = id(raw.reply_comment_id);
  return {
    commentId, answerId, rootCommentId: rootId,
    replyToCommentId: replyTo && replyTo !== "0" ? replyTo : null,
    contentText, authorName: text(record(author.member).name ?? author.name),
    createdAt: date(raw.created_time), likeCount: count(raw.like_count),
    contentStatus: raw.is_deleted === true || raw.is_delete === true ? "deleted"
      : raw.is_folded === true || raw.is_fold === true ? "folded"
      : contentHtml === undefined ? "unavailable" : contentText ? "available" : "empty",
  };
}

export function rootFrom(raw: RecordData, answerId: string): RootComment | undefined {
  const rootId = id(raw.id);
  if (!rootId) return undefined;
  const root = commentFrom(raw, answerId, rootId);
  if (!root) return undefined;
  const replies = new Collection<CommentReply>(item => item.commentId);
  replies.append(repliesFrom(rows(raw.child_comments), answerId, rootId));
  const childCommentCount = count(raw.child_comment_count) ?? null;
  return {
    ...root, childCommentCount,
    inlineReplies: replies.read({ offset: 0, limit: replies.count }).items,
    repliesComplete: childCommentCount === null ? null : replies.count >= childCommentCount,
  };
}

export function repliesFrom(data: RecordData[], answerId: string, rootId: string): CommentReply[] {
  return data.flatMap(row => {
    const reply = commentFrom(row, answerId, rootId);
    return reply && reply.commentId !== rootId ? [reply] : [];
  });
}
