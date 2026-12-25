import { z } from "zod";
import { ZhihuError } from "./error.js";
import type { McpProvider } from "../mcp/provider.js";
import { defineTool as defineMcpTool, type McpTool, type ToolDefinition } from "../mcp/tool.js";
import { answerDetail, answerSummary, getAnswerInput, listAnswersInput } from "./entity/answer.js";
import { commentReply, listCommentsInput, listRepliesInput, rootComment } from "./entity/comment.js";
import { pageResultSchema } from "./entity/pagination.js";
import { getQuestionInput, questionDetail, questionHit, searchQuestionsInput } from "./entity/question.js";
import type { ZhihuOperations } from "./operations.js";
import { loginStatusResult } from "./operations/login-status.js";
import { viewImageTool } from "./operations/view-image.js";

function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  definition: ToolDefinition<Input, Output>,
): McpTool {
  return defineMcpTool({
    ...definition,
    mapError: error => error instanceof ZhihuError ? { code: error.code, message: error.message } : undefined,
  });
}

export class ZhihuMcpClient implements McpProvider {
  constructor(private readonly operations: ZhihuOperations) {}

  getTools(): readonly McpTool[] {
    return [
      defineTool({
        name: "zhihu_check_login",
        description: "只读检查知乎首页是否显示账号菜单、第一条推荐帖是否可读。连续遇到 401 或 403 时可按需调用。",
        inputSchema: z.strictObject({}),
        outputSchema: loginStatusResult,
        execute: () => this.operations.checkLogin(),
      }),
      defineTool({
        name: "zhihu_search_questions",
        description: "按关键词搜索知乎问题，返回问题摘要和命中的回答 ID。同一关键词可按偏移继续读取。",
        inputSchema: searchQuestionsInput,
        outputSchema: pageResultSchema(questionHit),
        execute: input => this.operations.searchQuestions(input),
      }),
      defineTool({
        name: "zhihu_get_question",
        description: "按知乎问题 ID 读取问题标题、说明和回答数。",
        inputSchema: getQuestionInput,
        outputSchema: questionDetail,
        execute: ({ questionId }) => this.operations.getQuestion(questionId),
      }),
      defineTool({
        name: "zhihu_list_answers",
        description: "列出指定知乎问题下的回答摘要，支持默认排序和按时间排序。",
        inputSchema: listAnswersInput,
        outputSchema: pageResultSchema(answerSummary),
        execute: input => this.operations.listAnswers(input),
      }),
      defineTool({
        name: "zhihu_get_answer",
        description: "读取指定知乎回答的正文、图片地址和完整性状态。可用 zhihu_view_image 查看图片。",
        inputSchema: getAnswerInput,
        outputSchema: answerDetail,
        execute: input => this.operations.getAnswer(input),
      }),
      defineTool({
        name: "zhihu_list_comments",
        description: "列出指定回答的主评论和随评论返回的内嵌回复。",
        inputSchema: listCommentsInput,
        outputSchema: pageResultSchema(rootComment),
        execute: input => this.operations.listComments(input),
      }),
      defineTool({
        name: "zhihu_list_comment_replies",
        description: "读取指定根评论下的首批回复和回复关系。先从主评论列表取得根评论 ID。",
        inputSchema: listRepliesInput,
        outputSchema: pageResultSchema(commentReply),
        execute: input => this.operations.listCommentReplies(input),
      }),
      viewImageTool(),
    ];
  }
}
