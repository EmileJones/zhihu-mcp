import type { AnswerDetail, GetAnswerInput } from "../entity/answer.js";
import { ZhihuError } from "../error.js";
import { parseRichText, record, text, type RecordData } from "../utils/parse.js";
import { answerMetadataFrom } from "./answer-summary.js";

export function parseAnswerDetail(state: RecordData, ref: GetAnswerInput): AnswerDetail {
  const raw = record(record(record(state.entities).answers)[ref.answerId]);
  const metadata = answerMetadataFrom(raw, ref.questionId);
  const contentHtml = text(raw.content);
  if (metadata?.answerId !== ref.answerId || !contentHtml?.trim()) {
    throw new ZhihuError("unexpected_response", "The target answer body was missing from the document");
  }
  const truncated = raw.contentNeedTruncated ?? raw.content_need_truncated;
  const content = parseRichText(contentHtml);
  return {
    ...metadata, contentText: content.text, images: content.images,
    contentComplete: typeof truncated === "boolean" ? !truncated : null,
    incompleteReason: truncated === true ? "truncated" : undefined,
    source: "ssr",
  };
}
