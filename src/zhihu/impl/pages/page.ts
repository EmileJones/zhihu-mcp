import type { AnswerDetail, AnswerSort, AnswerSummary } from "../../entity/answer.js";
import type { CommentReply, CommentSort, RootComment } from "../../entity/comment.js";
import type { PageQuery, PageResult } from "../../entity/pagination.js";
import type { QuestionDetail, QuestionHit } from "../../entity/question.js";

export interface CompletedPageResults<Item> {
  read(query: Required<PageQuery>): PageResult<Item>;
}

export interface CompletedComments {
  comments: ReadonlyMap<CommentSort, CompletedPageResults<RootComment>>;
  replies: ReadonlyMap<string, CompletedPageResults<CommentReply>>;
}

export interface ZhihuPage<Kind extends string = string, Opened = unknown> {
  readonly kind: Kind;
  open(timeoutMs: number): Promise<Opened>;
}

export interface ZhihuHomePage extends ZhihuPage<"home", ZhihuHomePage> {
  hasSessionCookie(): Promise<boolean>;
  openForManualCheck(timeoutMs: number): Promise<number | undefined>;
  openForSearch(timeoutMs: number): Promise<ZhihuHomePage>;
  submitSearch(keyword: string, timeoutMs: number): Promise<ZhihuSearchPage>;
  waitForAccountMenu(timeoutMs: number): Promise<boolean>;
  openFirstRecommendation(timeoutMs: number): Promise<ZhihuQuestionPage | ZhihuAnswerPage | ZhihuArticlePage | undefined>;
}

export interface ZhihuSearchPage extends ZhihuPage<"search", ZhihuSearchPage> {
  read(query: Required<PageQuery>, timeoutMs: number): Promise<PageResult<QuestionHit>>;
  completedResults(): CompletedPageResults<QuestionHit> | undefined;
}

export interface ZhihuQuestionPage extends ZhihuPage<"question", ZhihuQuestionPage> {
  open(timeoutMs: number, from?: ZhihuHomePage): Promise<ZhihuQuestionPage>;
  readDetail(timeoutMs: number): Promise<QuestionDetail>;
  readAnswers(sort: AnswerSort, query: Required<PageQuery>, timeoutMs: number): Promise<PageResult<AnswerSummary>>;
  completedAnswers(sort: AnswerSort): CompletedPageResults<AnswerSummary> | undefined;
}

export interface ZhihuAnswerPage extends ZhihuPage<"answer", ZhihuAnswerPage> {
  open(timeoutMs: number, from?: ZhihuHomePage): Promise<ZhihuAnswerPage>;
  readDetail(timeoutMs: number): Promise<AnswerDetail>;
  readComments(sort: CommentSort, query: Required<PageQuery>, timeoutMs: number): Promise<PageResult<RootComment>>;
  readReplies(rootId: string, query: Required<PageQuery>, timeoutMs: number): Promise<PageResult<CommentReply>>;
  completedComments(): CompletedComments | undefined;
}

export interface ZhihuArticlePage extends ZhihuPage<"article", ZhihuArticlePage> {
  open(timeoutMs: number, from?: ZhihuHomePage): Promise<ZhihuArticlePage>;
  readDetail(timeoutMs: number): Promise<{ title: string; content: string } | undefined>;
}

export interface ZhihuSignInPage extends ZhihuPage<"sign-in", number | undefined> {
  isLoggedIn(): Promise<boolean>;
  captureQrCode(): Promise<Buffer | undefined>;
}
