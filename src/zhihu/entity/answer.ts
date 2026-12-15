import { z } from "zod";
import { pageQueryShape } from "./pagination.js";
import { questionRef, zhihuId } from "./question.js";

export const answerRef = {
  ...questionRef,
  answerId: zhihuId.describe("指定回答的知乎 ID"),
};
export const getAnswerInput = z.object(answerRef);
export const listAnswersInput = z.object({
  ...questionRef,
  ...pageQueryShape(5),
  sort: z.enum(["default", "updated"]).default("default").describe("默认排序或按时间排序"),
});
export const answerSummary = z.object({
  ...answerRef,
  excerpt: z.string().describe("回答摘要"),
  authorName: z.string().optional().describe("公开作者名称"),
  createdAt: z.string().optional().describe("创建时间，ISO 8601"),
  updatedAt: z.string().optional().describe("更新时间，ISO 8601"),
  voteCount: z.number().int().nonnegative().optional().describe("赞同数"),
  commentCount: z.number().int().nonnegative().optional().describe("评论数"),
});
export const answerDetail = answerSummary.extend({
  contentText: z.string().describe("正文文本，保留段落和代码块"),
  contentComplete: z.boolean().nullable().describe("正文是否完整，null 表示无法确认"),
  incompleteReason: z.string().optional().describe("发现的正文截断原因"),
  source: z.literal("ssr").describe("数据来自问题页内嵌状态"),
});
export type AnswerSummary = z.infer<typeof answerSummary>;
export type AnswerDetail = z.infer<typeof answerDetail>;
export type GetAnswerInput = z.input<typeof getAnswerInput>;
export type ListAnswersInput = z.input<typeof listAnswersInput>;
