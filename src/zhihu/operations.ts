import type { AnswerDetail, AnswerSummary, GetAnswerInput, ListAnswersInput } from "./entity/answer.js";
import type { CommentReply, ListCommentsInput, ListRepliesInput, RootComment } from "./entity/comment.js";
import type { PagedItems } from "./entity/pagination.js";
import type { QuestionDetail, QuestionHit, SearchQuestionsInput } from "./entity/question.js";
import type { LoginStatusResult } from "./operations/login-status.js";

export interface ZhihuOperations {
  checkLogin(): Promise<LoginStatusResult>;
  searchQuestions(input: SearchQuestionsInput): Promise<PagedItems<QuestionHit>>;
  getQuestion(questionId: string): Promise<QuestionDetail>;
  listAnswers(input: ListAnswersInput): Promise<PagedItems<AnswerSummary>>;
  getAnswer(input: GetAnswerInput): Promise<AnswerDetail>;
  listComments(input: ListCommentsInput): Promise<PagedItems<RootComment>>;
  listCommentReplies(input: ListRepliesInput): Promise<PagedItems<CommentReply>>;
}
