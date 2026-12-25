export const zhihuOrigin = "https://www.zhihu.com";

export function questionUrl(questionId: string): string {
  return `${zhihuOrigin}/question/${questionId}`;
}

export function answerUrl(questionId: string, answerId: string): string {
  return `${questionUrl(questionId)}/answer/${answerId}`;
}
