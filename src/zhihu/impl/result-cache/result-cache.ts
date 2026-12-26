import type { ListSnapshot } from "../../entity/pagination.js";
import type { AnswerDetail, AnswerSummary } from "../../entity/answer.js";
import type { CommentReply, RootComment } from "../../entity/comment.js";
import type { QuestionDetail, QuestionHit } from "../../entity/question.js";

export interface ZhihuCacheEntries {
  question: QuestionDetail;
  answer: AnswerDetail;
  search: ListSnapshot<QuestionHit>;
  answers: ListSnapshot<AnswerSummary>;
  comments: ListSnapshot<RootComment>;
  replies: ListSnapshot<CommentReply>;
}

export interface ZhihuResultCache {
  get<K extends keyof ZhihuCacheEntries>(kind: K, id: string): ZhihuCacheEntries[K] | undefined;
  set<K extends keyof ZhihuCacheEntries>(kind: K, id: string, value: ZhihuCacheEntries[K]): void;
  delete(kind: keyof ZhihuCacheEntries, id: string): void;
  close(): void;
}
