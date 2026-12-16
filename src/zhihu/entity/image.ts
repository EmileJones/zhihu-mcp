import { z } from "zod";

export const imageReferences = z.array(z.object({
  index: z.number().int().positive().describe("对应文本中的图片编号"),
  url: z.url().nullable().describe("可传给 zhihu_view_images 的图片地址，null 表示地址不可用"),
}));
