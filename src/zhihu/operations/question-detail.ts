import type { QuestionDetail } from "../entity/question.js";
import { ZhihuError } from "../error.js";
import { count, id, parseRichText, record, text, type RecordData } from "../utils/parse.js";
import { questionUrl } from "../utils/urls.js";

export function parseQuestionDetail(state: RecordData, questionId: string): QuestionDetail {
  const question = record(record(record(state.entities).questions)[questionId]);
  const title = text(question.title);
  const answerCount = count(question.answerCount);
  if (id(question.id) !== questionId || !title || answerCount === undefined) {
    throw new ZhihuError("unexpected_response", "The target question was missing from the document");
  }
  const detail = parseRichText(text(question.detail) ?? "");
  return {
    questionId, title, url: questionUrl(questionId),
    detailText: detail.text, detailImages: detail.images, answerCount,
  };
}
