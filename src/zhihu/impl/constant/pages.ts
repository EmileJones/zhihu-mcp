export const homepage = {
  path: "/",
  accountMenu: "header button.AppHeader-profileEntry",
  recommendation: "main .TopstoryItem-isRecommend",
  recommendationLink: ".ContentItem-title a[href]",
  questionOrAnswerPath: /^\/question\/(\d+)(?:\/answer\/(\d+))?\/?$/,
  articlePath: /^\/p\/(\d+)\/?$/,
} as const;

export const searchPage = {
  path: "/search",
  apiPath: "/api/v4/search_v3",
  input: 'input[role="combobox"]:visible',
} as const;

export const questionPage = {
  sortSelectorName: "默认排序",
  updatedSortName: "按时间排序",
} as const;

export const answerPage = {
  commentButtonText: /条评论/,
  latestSortName: "最新",
  expandRepliesName: /展开其他|查看全部.*条回复/,
  commentItem: ".CommentItem, .CommentItemV2, [data-comment-id]",
} as const;

export const signInPage = {
  path: "/signin",
  qrCanvas: "canvas.Qrcode-qrcode",
} as const;
