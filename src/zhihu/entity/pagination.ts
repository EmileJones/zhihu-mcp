import { z } from "zod";
import { errors } from "playwright";
import { ZhihuError } from "../../browser/page.js";

export function pageQueryShape(defaultLimit: number) {
  return {
    offset: z.number().int().nonnegative().default(0)
      .describe("跳过的去重结果数，从 0 开始"),
    limit: z.number().int().min(1).max(50).default(defaultLimit)
      .describe("本次最多返回的结果数"),
  };
}

export const pageStopReason = z.enum([
  "limit", "end", "offset_not_loaded", "continuation_unavailable",
  "pagination_unsupported", "stalled", "login_required",
  "verification_required", "access_restricted", "rate_limited",
]);
export type PageStopReason = z.infer<typeof pageStopReason>;
export type PageQuery = { limit?: number; offset?: number };

export function pageResultSchema<Item extends z.ZodType>(item: Item) {
  return z.object({
    items: z.array(item).describe("当前区间内已取得的条目"),
    page: z.object({
      offset: z.number().int().nonnegative().describe("本次请求的起始偏移"),
      limit: z.number().int().positive().describe("本次请求的条数上限"),
      hasMore: z.boolean().nullable().describe("当前区间之后是否还有结果，null 表示未知"),
    }),
  });
}

export type PagedItems<Item> = {
  items: Item[];
  page: {
    offset: number;
    limit: number;
    hasMore: boolean | null;
  };
};

export type PageResult<Item> = PagedItems<Item> & {
  page: {
    cachedCount: number;
    stopReason: PageStopReason;
  };
};

export function pageStop(error: unknown): PageStopReason {
  if (error instanceof errors.TimeoutError) return "stalled";
  if (error instanceof ZhihuError) {
    const reason = pageStopReason.safeParse(error.code);
    if (reason.success) return reason.data;
  }
  throw error;
}
