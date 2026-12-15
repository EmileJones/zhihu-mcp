import type { AnswerSummary } from "../entity/answer.js";
import { count, date, htmlToText, id, record, text, type RecordData } from "../utils/parse.js";

export function answerFrom(raw: RecordData, questionId: string): AnswerSummary | undefined {
  const answerId = id(raw.id);
  if (!answerId || id(record(raw.question).id ?? raw.question_id) !== questionId) return undefined;
  return {
    answerId, questionId,
    excerpt: htmlToText(text(raw.excerpt) ?? ""),
    authorName: text(record(raw.author).name),
    createdAt: date(raw.createdTime ?? raw.created_time),
    updatedAt: date(raw.updatedTime ?? raw.updated_time),
    voteCount: count(raw.voteupCount ?? raw.voteup_count),
    commentCount: count(raw.commentCount ?? raw.comment_count),
  };
}
