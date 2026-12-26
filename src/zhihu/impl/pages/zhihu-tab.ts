import type { Cookie, Page } from "playwright";
import type { AnswerDetail, AnswerSort, AnswerSummary, GetAnswerInput } from "../../entity/answer.js";
import type { CommentReply, CommentSort, RootComment } from "../../entity/comment.js";
import type { LoginStatusResult } from "../../entity/login.js";
import type { ListSnapshot, PageQuery, PageResult } from "../../entity/pagination.js";
import type { QuestionDetail, QuestionHit } from "../../entity/question.js";
import type { CommentSnapshots, ZhihuPage, ZhihuSignInPage } from "./page.js";

export type ZhihuTabStatus = "new" | "opening" | "open" | "closing" | "closed";

export interface TabListResult<Item> {
  result: PageResult<Item>;
  snapshot?: ListSnapshot<Item>;
}

export interface TabCommentResult<Item> {
  result: PageResult<Item>;
  snapshots: CommentSnapshots;
}

export interface ZhihuTab {
  readonly status: ZhihuTabStatus;
  open(): Promise<string>;
  close(): Promise<void>;
  checkLogin(timeout: number, deadlineMs: number): Promise<LoginStatusResult>;
  openSignIn(timeout: number): Promise<number | undefined>;
  readSignIn(withQr: boolean): Promise<{ loggedIn: boolean; image: Buffer | undefined }>;
  openHomeForManualCheck(timeout: number): Promise<number | undefined>;
  getQuestion(questionId: string, timeout: number, deadlineMs: number): Promise<QuestionDetail>;
  getAnswer(ref: GetAnswerInput, timeout: number, deadlineMs: number): Promise<AnswerDetail>;
  searchQuestions(
    keyword: string, query: Required<PageQuery>, timeout: number, deadlineMs: number,
  ): Promise<TabListResult<QuestionHit>>;
  listAnswers(
    questionId: string, sort: AnswerSort, query: Required<PageQuery>, timeout: number, deadlineMs: number,
  ): Promise<TabListResult<AnswerSummary>>;
  listComments(
    ref: GetAnswerInput, sort: CommentSort, query: Required<PageQuery>, timeout: number, deadlineMs: number,
  ): Promise<TabCommentResult<RootComment>>;
  listCommentReplies(
    ref: GetAnswerInput, rootId: string, query: Required<PageQuery>, timeout: number, deadlineMs: number,
  ): Promise<TabCommentResult<CommentReply>>;
}

export interface PageTab {
  readonly revision: number;
  isCurrent(owner: ZhihuPage): boolean;
  run<T>(owner: ZhihuPage, action: (page: Page) => Promise<T>): Promise<T>;
  runDuringSignIn<T>(owner: ZhihuSignInPage, action: (page: Page) => Promise<T>): Promise<T>;
  readCookies(origin: string): Promise<Cookie[]>;
  navigate<T>(next: ZhihuPage, action: (page: Page) => Promise<T>, from?: ZhihuPage): Promise<T>;
}
