import { z } from "zod";
import type { PaginatedResults } from "../utils/pagination.js";
import { answerRef } from "./answer.js";
import { imageReferences } from "./image.js";
import { pageQueryShape } from "./pagination.js";
import { zhihuId } from "./question.js";

export const listCommentsInput = z.object({
  ...answerRef,
  ...pageQueryShape(20),
  sort: z.enum(["score", "ts"]).default("score").describe("默认排序或最新评论"),
});
export const listRepliesInput = z.object({
  ...answerRef,
  rootCommentId: zhihuId.describe("要展开的根评论 ID"),
  ...pageQueryShape(20),
});
export const commentReply = z.object({
  commentId: zhihuId.describe("评论 ID"),
  answerId: answerRef.answerId,
  url: z.url().describe("评论所属回答的知乎原文链接"),
  rootCommentId: zhihuId.describe("所属根评论 ID"),
  replyToCommentId: zhihuId.nullable().describe("被回复的评论 ID"),
  contentText: z.string().describe("评论正文文本"),
  images: imageReferences,
  authorName: z.string().optional().describe("公开作者名称"),
  createdAt: z.string().optional().describe("创建时间，ISO 8601"),
  likeCount: z.number().int().nonnegative().optional().describe("点赞数"),
  contentStatus: z.enum(["available", "empty", "deleted", "folded", "unavailable"])
    .describe("评论正文的可用状态"),
});
export const rootComment = commentReply.extend({
  childCommentCount: z.number().int().nonnegative().nullable().describe("页面报告的回复数"),
  inlineReplies: z.array(commentReply).describe("随根评论返回的内嵌回复"),
  repliesComplete: z.boolean().nullable().describe("内嵌回复是否完整，null 表示未知"),
});
export type CommentReply = z.infer<typeof commentReply>;
export type RootComment = z.infer<typeof rootComment>;
export type ListCommentsInput = z.input<typeof listCommentsInput>;
export type ListRepliesInput = z.input<typeof listRepliesInput>;
export type CommentSort = z.output<typeof listCommentsInput>["sort"];

export interface CompletedComments {
  comments: Map<CommentSort, PaginatedResults<RootComment>>;
  replies: Map<string, PaginatedResults<CommentReply>>;
}
