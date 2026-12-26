import { z } from "zod";
import { answerRef } from "./zhihu-id.js";

const imageIndex = z.number().int().positive().describe("对应回答正文中的图片编号，从 1 开始");

export const imageReferences = z.array(z.object({
  index: z.number().int().positive().describe("对应文本中的图片编号"),
  url: z.url().nullable().describe("可传给 zhihu_view_image 的图片地址，null 表示地址不可用"),
}));

const imageUrlInput = z.strictObject({
  url: z.string().min(1).max(4096).describe("要查看的知乎图片地址"),
});

export const answerImageReference = z.strictObject({ ...answerRef, index: imageIndex });
export type AnswerImageReference = z.infer<typeof answerImageReference>;

// MCP requires an object at the root of the tool input schema.
const imageInputForms = [imageUrlInput, answerImageReference];
export const viewImageInput = z.strictObject({
  ...imageUrlInput.partial().shape,
  ...answerImageReference.partial().shape,
}).refine(input => imageInputForms.some(form => form.safeParse(input).success), {
  message: "请传入图片 URL，或同时传入问题 ID、回答 ID 和图片编号。",
}).meta({
  oneOf: imageInputForms.map(form => z.toJSONSchema(form, { io: "input" })),
});

export const imageMimeType = z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]);
export type ImageMimeType = z.infer<typeof imageMimeType>;

export type ImageDownloadErrorCode =
  | "invalid_url" | "redirect" | "http_error" | "unsupported_image"
  | "too_large" | "timeout" | "download_failed";

export type ImageErrorCode = ImageDownloadErrorCode | "cache_miss" | "image_not_found" | "image_url_unavailable";

export type ImageDownload =
  | { mimeType: ImageMimeType; data: Buffer }
  | { code: ImageErrorCode; message: string };
