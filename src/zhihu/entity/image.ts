import { z } from "zod";

export const imageReferences = z.array(z.object({
  index: z.number().int().positive().describe("对应文本中的图片编号"),
  url: z.url().nullable().describe("可传给 zhihu_view_image 的图片地址，null 表示地址不可用"),
}));

export const viewImageInput = z.object({
  url: z.string().min(1).max(4096).describe("要查看的知乎图片地址"),
});

export const imageMimeType = z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]);
export type ImageMimeType = z.infer<typeof imageMimeType>;

export type ImageErrorCode =
  | "invalid_url" | "redirect" | "http_error" | "unsupported_image"
  | "too_large" | "timeout" | "download_failed";

export type ImageDownload =
  | { mimeType: ImageMimeType; data: Buffer }
  | { code: ImageErrorCode; message: string };
