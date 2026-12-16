import type { AnswerSummary } from "../entity/answer.js";
import { count, date, id, parseRichText, record, text, type RecordData } from "../utils/parse.js";
import { answerUrl } from "../utils/urls.js";

export function answerMetadataFrom(raw: RecordData, questionId: string) {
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

export function answerFrom(raw: RecordData, questionId: string): AnswerSummary | undefined {
  const metadata = answerMetadataFrom(raw, questionId);
  if (!metadata) return undefined;
  const excerpt = parseRichText(text(raw.excerpt) ?? "");
  return { ...metadata, excerpt: excerpt.text, excerptImages: excerpt.images };
}
