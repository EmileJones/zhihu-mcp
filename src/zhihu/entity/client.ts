import type { AnswerDetail, AnswerSummary, GetAnswerInput, ListAnswersInput } from "./answer.js";
import type { CommentReply, ListCommentsInput, ListRepliesInput, RootComment } from "./comment.js";
import type { PagedItems } from "./pagination.js";
import type { QuestionDetail, QuestionHit, SearchQuestionsInput } from "./question.js";
import type { LoginStatusResult } from "./login.js";
import type { ImageDownload } from "./image.js";

export interface ZhihuQueryClient {
  checkLogin(): Promise<LoginStatusResult>;
  searchQuestions(input: SearchQuestionsInput): Promise<PagedItems<QuestionHit>>;
  getQuestion(questionId: string): Promise<QuestionDetail>;
  listAnswers(input: ListAnswersInput): Promise<PagedItems<AnswerSummary>>;
  getAnswer(input: GetAnswerInput): Promise<AnswerDetail>;
  listComments(input: ListCommentsInput): Promise<PagedItems<RootComment>>;
  listCommentReplies(input: ListRepliesInput): Promise<PagedItems<CommentReply>>;
  viewImage(url: string): Promise<ImageDownload>;
}

export interface ZhihuClientOptions {
  readonly browser: {
    readonly storageStatePath?: string;
    readonly headed: boolean;
    readonly responseTimeoutMs: number;
  };
  readonly pageCache: {
    readonly idleTtlMs: number;
    readonly maxPages: number;
    readonly taskTimeoutSeconds: number;
  };
}
