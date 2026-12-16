import type { GetAnswerInput } from "../entity/answer.js";
import type { CommentReply, RootComment } from "../entity/comment.js";
import { Collection } from "../utils/pagination.js";
import { count, date, id, parseRichText, record, rows, text, type RecordData } from "../utils/parse.js";
import { answerUrl } from "../utils/urls.js";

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

export function rootFrom(raw: RecordData, { questionId, answerId }: GetAnswerInput): RootComment | undefined {
  const rootId = id(raw.id);
  if (!rootId) return undefined;
  const source = { answerId, url: answerUrl(questionId, answerId) };
  const root = commentFrom(raw, source, rootId);
  if (!root) return undefined;
  const replies = new Collection<CommentReply>(item => item.commentId);
  replies.append(repliesFrom(rows(raw.child_comments), source, rootId));
  const childCommentCount = count(raw.child_comment_count) ?? null;
  return {
    ...root, childCommentCount,
    inlineReplies: replies.read({ offset: 0, limit: replies.count }).items,
    repliesComplete: childCommentCount === null ? null : replies.count >= childCommentCount,
  };
}

export function repliesFrom(data: RecordData[], source: CommentSource, rootId: string): CommentReply[] {
  return data.flatMap(row => {
    const reply = commentFrom(row, source, rootId);
    return reply && reply.commentId !== rootId ? [reply] : [];
  });
}
