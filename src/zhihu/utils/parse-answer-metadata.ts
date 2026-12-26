import { count, date, id, record, text, type RecordData } from "./parse.js";
import { answerUrl } from "./urls.js";

export function parseAnswerMetadata(raw: RecordData, questionId: string) {
  const answerId = id(raw.id);
  if (!answerId || id(record(raw.question).id ?? raw.question_id) !== questionId) return undefined;
  return {
    answerId, questionId, url: answerUrl(questionId, answerId),
    authorName: text(record(raw.author).name),
    createdAt: date(raw.createdTime ?? raw.created_time),
    updatedAt: date(raw.updatedTime ?? raw.updated_time),
    voteCount: count(raw.voteupCount ?? raw.voteup_count),
    commentCount: count(raw.commentCount ?? raw.comment_count),
  };
}
