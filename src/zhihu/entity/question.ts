import { z } from "zod";
import { imageReferences } from "./image.js";
import { pageQueryShape } from "./pagination.js";

export const zhihuId = z.string().regex(/^\d+$/);
export const questionRef = { questionId: zhihuId.describe("知乎问题 ID，使用数字字符串") };
export const getQuestionInput = z.object(questionRef);
export const searchQuestionsInput = z.object({
  keyword: z.string().trim().min(1).describe("要搜索的关键词"),
  ...pageQueryShape(10),
});
export const questionHit = z.object({
  ...questionRef,
  url: z.url().describe("知乎问题原文链接"),
  title: z.string().describe("问题标题"),
  titleImages: imageReferences,
  excerpt: z.string().optional().describe("搜索结果里的摘要"),
  excerptImages: imageReferences,
  matchedAnswerIds: z.array(zhihuId).describe("此次搜索命中的回答 ID"),
});
export const questionDetail = z.object({
  ...questionRef,
  url: z.url().describe("知乎问题原文链接"),
  title: z.string().describe("问题标题"),
  detailText: z.string().describe("问题补充说明，未填写时为空"),
  detailImages: imageReferences,
  answerCount: z.number().int().nonnegative().describe("知乎页面显示的回答总数"),
});
export type QuestionHit = z.infer<typeof questionHit>;
export type QuestionDetail = z.infer<typeof questionDetail>;
export type SearchQuestionsInput = z.input<typeof searchQuestionsInput>;
