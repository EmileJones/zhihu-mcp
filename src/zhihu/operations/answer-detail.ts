import type { Page } from "playwright";
import { visit, ZhihuError } from "../../browser/page.js";
import type { AnswerDetail, GetAnswerInput } from "../entity/answer.js";
import { htmlToText, initialState, record, text } from "../utils/parse.js";
import { answerFrom } from "./answer-summary.js";

export async function readAnswer(page: Page, ref: GetAnswerInput, timeout: number): Promise<AnswerDetail> {
  const path = `/question/${ref.questionId}/answer/${ref.answerId}`;
  const response = await visit(page, path, timeout, { waitForDocumentReload: true });
  const state = await initialState(response, timeout);
  const raw = record(record(record(state.entities).answers)[ref.answerId]);
  const summary = answerFrom(raw, ref.questionId);
  const contentHtml = text(raw.content);
  if (summary?.answerId !== ref.answerId || !contentHtml?.trim()) {
    throw new ZhihuError("unexpected_response", "The target answer body was missing from the document");
  }
  const truncated = raw.contentNeedTruncated ?? raw.content_need_truncated;
  return {
    ...summary, contentText: htmlToText(contentHtml),
    contentComplete: typeof truncated === "boolean" ? !truncated : null,
    incompleteReason: truncated === true ? "truncated" : undefined,
    source: "ssr",
  };
}
