import { z } from "zod";
import { DEFAULT_ANSWER_COMMENT_LIMIT } from "../../config.js";
import { AppError } from "../../error/index.js";
import {
  answerDetail,
  answerImageReference,
  answerSummary,
  checkLoginInput,
  commentReply,
  getAnswerInput,
  getQuestionInput,
  listAnswersInput,
  listCommentsInput,
  listRepliesInput,
  loginStatusResult,
  pageResultSchema,
  questionDetail,
  questionHit,
  rootComment,
  searchQuestionsInput,
  viewImageInput,
  type GetAnswerInput,
  type RootComment,
  type ZhihuQueryClient,
} from "../../zhihu/index.js";
import type { McpProvider, McpTool, ToolDefinition } from "../tool.js";
import { defineTool } from "./tool.js";

function defineZhihuTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  definition: ToolDefinition<Input, Output>,
): McpTool {
  return defineTool({
    ...definition,
    mapError: error => error instanceof AppError ? { code: error.code, message: error.message } : undefined,
  });
}

const answerWithComments = answerDetail.extend({
  comments: rootComment.array().describe("回答的首批主评论，使用知乎默认排序"),
  hasMoreComments: z.boolean().nullable().describe("首批主评论之后是否还有主评论，null 表示未知"),
});

async function readAnswerComments(client: ZhihuQueryClient, ref: GetAnswerInput, limit: number) {
  let comments: RootComment[] = [];
  try {
    const first = await client.listComments({ ...ref, sort: "score", offset: 0, limit });
    comments = first.items;
    if (first.page.hasMore !== null || comments.length < limit) {
      return { comments, hasMoreComments: first.page.hasMore };
    }

    const next = await client.listComments({ ...ref, sort: "score", offset: comments.length, limit: 1 });
    return { comments, hasMoreComments: next.items.length > 0 ? true : next.page.hasMore };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { comments, hasMoreComments: null };
  }
}

export function createZhihuTools(client: ZhihuQueryClient, answerCommentLimit = DEFAULT_ANSWER_COMMENT_LIMIT): McpProvider {
  return {
    getTools: () => [
      defineZhihuTool({
        name: "zhihu_check_login",
        description: "只读检查知乎首页是否显示账号菜单、第一条推荐帖是否可读。连续遇到 401 或 403 时可按需调用。",
        inputSchema: checkLoginInput,
        outputSchema: loginStatusResult,
        execute: () => client.checkLogin(),
      }),
      defineZhihuTool({
        name: "zhihu_search_questions",
        description: "按关键词搜索知乎问题，返回问题摘要和命中的回答 ID。同一关键词可按偏移继续读取。",
        inputSchema: searchQuestionsInput,
        outputSchema: pageResultSchema(questionHit),
        execute: input => client.searchQuestions(input),
      }),
      defineZhihuTool({
        name: "zhihu_get_question",
        description: "按知乎问题 ID 读取问题标题、说明和回答数。",
        inputSchema: getQuestionInput,
        outputSchema: questionDetail,
        execute: ({ questionId }) => client.getQuestion(questionId),
      }),
      defineZhihuTool({
        name: "zhihu_list_answers",
        description: "列出指定知乎问题下的回答摘要，支持默认排序和按时间排序。",
        inputSchema: listAnswersInput,
        outputSchema: pageResultSchema(answerSummary),
        execute: input => client.listAnswers(input),
      }),
      defineZhihuTool({
        name: "zhihu_get_answer",
        description: "读取指定知乎回答的正文、完整性状态、图片地址和首批主评论。可用 zhihu_view_image 查看图片，或用 zhihu_list_comments 从已返回的主评论数继续读取。",
        inputSchema: getAnswerInput,
        outputSchema: answerWithComments,
        execute: async input => {
          const answer = await client.getAnswer(input);
          return { ...answer, ...await readAnswerComments(client, input, answerCommentLimit) };
        },
      }),
      defineZhihuTool({
        name: "zhihu_list_comments",
        description: "列出指定回答的主评论和随评论返回的内嵌回复。",
        inputSchema: listCommentsInput,
        outputSchema: pageResultSchema(rootComment),
        execute: input => client.listComments(input),
      }),
      defineZhihuTool({
        name: "zhihu_list_comment_replies",
        description: "读取指定根评论下的首批回复和回复关系。先从主评论列表取得根评论 ID。",
        inputSchema: listRepliesInput,
        outputSchema: pageResultSchema(commentReply),
        execute: input => client.listCommentReplies(input),
      }),
      createZhihuImageTool(client),
    ],
  };
}

export function createZhihuImageTool(client: Pick<ZhihuQueryClient, "viewImage">): McpTool {
  const name = "zhihu_view_image";
  return {
    name,
    register(server) {
      server.registerTool(name, {
        description: "查看一张知乎图片。传入图片 URL，或传入问题 ID、回答 ID 和已缓存回答正文中的图片编号。",
        inputSchema: viewImageInput,
      }, async input => {
        const image = await client.viewImage(input.url ?? answerImageReference.parse(input));
        if ("code" in image) {
          return { isError: true, content: [{ type: "text", text: JSON.stringify(image) }] };
        }
        return {
          content: [{ type: "image", mimeType: image.mimeType, data: image.data.toString("base64") }],
        };
      });
    },
  };
}
