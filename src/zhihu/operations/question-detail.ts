import type { Page } from "playwright";
import { visit, ZhihuError } from "../../browser/page.js";
import type { QuestionDetail } from "../entity/question.js";
import { count, id, initialState, parseRichText, record, text } from "../utils/parse.js";
import { questionUrl } from "../utils/urls.js";

export async function readQuestion(page: Page, questionId: string, timeout: number): Promise<QuestionDetail> {
  const path = `/question/${questionId}`;
  const response = await visit(page, path, timeout, { waitForDocumentReload: true });
  const state = await initialState(response, timeout);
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
