import type { AnswerDetail, AnswerSummary, GetAnswerInput, ListAnswersInput } from "./entity/answer.js";
import type { CommentReply, ListCommentsInput, ListRepliesInput, RootComment } from "./entity/comment.js";
import type { PagedItems } from "./entity/pagination.js";
import type { QuestionDetail, QuestionHit, SearchQuestionsInput } from "./entity/question.js";
import type { LoginStatusResult } from "./entity/login.js";
import type { AnswerImageReference, ImageDownload } from "./entity/image.js";

export interface ZhihuQueryClient {
  checkLogin(): Promise<LoginStatusResult>;
  searchQuestions(input: SearchQuestionsInput): Promise<PagedItems<QuestionHit>>;
  getQuestion(questionId: string): Promise<QuestionDetail>;
  listAnswers(input: ListAnswersInput): Promise<PagedItems<AnswerSummary>>;
  getAnswer(input: GetAnswerInput): Promise<AnswerDetail>;
  listComments(input: ListCommentsInput): Promise<PagedItems<RootComment>>;
  listCommentReplies(input: ListRepliesInput): Promise<PagedItems<CommentReply>>;
  viewImage(input: string | AnswerImageReference): Promise<ImageDownload>;
}

export interface ZhihuClient extends ZhihuQueryClient {
  close(): Promise<void>;
}
