export type { ZhihuClient, ZhihuQueryClient } from "./client.js";
export {
  loginInBrowser, loginWithQrCode, openHomeForManualCheck, openZhihuClient,
} from "./impl/playwright-zhihu-client.js";
export { ZhihuError } from "./error/index.js";
export { loginCheckFailure } from "./impl/login-diagnostics.js";

export {
  answerDetail, answerSummary, getAnswerInput, listAnswersInput,
  type AnswerDetail, type AnswerSummary, type GetAnswerInput, type ListAnswersInput,
} from "./entity/answer.js";
export type { ZhihuClientOptions } from "./entity/client-options.js";
export {
  commentReply, listCommentsInput, listRepliesInput, rootComment,
  type CommentReply, type ListCommentsInput, type ListRepliesInput, type RootComment,
} from "./entity/comment.js";
export { answerImageReference, viewImageInput, type AnswerImageReference, type ImageDownload } from "./entity/image.js";
export {
  checkLoginInput, loginStatusResult,
  type LoginOptions, type LoginQrCode, type LoginStatusResult, type ManualHomeCheckOptions, type QrLoginOptions,
} from "./entity/login.js";
export { pageResultSchema, type PagedItems } from "./entity/pagination.js";
export {
  getQuestionInput, questionDetail, questionHit, searchQuestionsInput,
  type QuestionDetail, type QuestionHit, type SearchQuestionsInput,
} from "./entity/question.js";
