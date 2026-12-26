import { z } from "zod";

export const zhihuId = z.string().regex(/^\d+$/);
export const questionRef = { questionId: zhihuId.describe("知乎问题 ID，使用数字字符串") };
export const answerRef = {
  ...questionRef,
  answerId: zhihuId.describe("指定回答的知乎 ID"),
};
