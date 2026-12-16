import { z } from "zod";
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import type { McpTool } from "../../mcp/tool.js";
import { imageUrl } from "../utils/image-url.js";

const maxImageBytes = 2 * 1024 * 1024;
const imageTimeoutMs = 10_000;
const mimeTypeSchema = z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]);
type ImageMimeType = z.infer<typeof mimeTypeSchema>;

const resultRef = { index: z.number().int().positive(), url: z.string() };
const outputSchema = z.object({
  images: z.array(z.discriminatedUnion("ok", [
    z.object({ ...resultRef, ok: z.literal(true), mimeType: mimeTypeSchema }),
    z.object({ ...resultRef, ok: z.literal(false), reason: z.enum([
      "invalid_url", "redirect", "http_error", "unsupported_image", "too_large", "timeout", "download_failed",
    ]) }),
  ])),
});
type ImageResult = z.infer<typeof outputSchema>["images"][number];

function hasImageSignature(data: Buffer, mimeType: ImageMimeType): boolean {
  switch (mimeType) {
    case "image/jpeg": return data.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/png": return data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/gif": return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("latin1"));
    case "image/webp": return data.subarray(0, 4).toString("latin1") === "RIFF" &&
      data.subarray(8, 12).toString("latin1") === "WEBP";
  }
}

async function downloadImage(url: string, index: number, fetchImage: typeof fetch) {
  const failure = (reason: Extract<ImageResult, { ok: false }>["reason"]) => ({
    result: { index, url, ok: false as const, reason },
  });
  const target = imageUrl(url);
  if (!target) return failure("invalid_url");

  const signal = AbortSignal.timeout(imageTimeoutMs);
  let response: Response | undefined;
  try {
    response = await fetchImage(target, { redirect: "manual", credentials: "omit", signal });
    if (response.status >= 300 && response.status < 400) return failure("redirect");
    if (!response.ok) return failure("http_error");
    const mime = mimeTypeSchema.safeParse(response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase());
    if (!mime.success || !response.body) return failure("unsupported_image");
    if (Number(response.headers.get("content-length")) > maxImageBytes) return failure("too_large");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxImageBytes) return failure("too_large");
        if (value.byteLength > 0) chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const data = Buffer.concat(chunks, bytes);
    if (!hasImageSignature(data, mime.data)) return failure("unsupported_image");
    return { result: { index, url, ok: true as const, mimeType: mime.data }, data };
  } catch {
    return failure(signal.aborted ? "timeout" : "download_failed");
  } finally {
    void response?.body?.cancel().catch(() => undefined);
  }
}

export function viewImagesTool(fetchImage: typeof fetch = fetch): McpTool {
  const name = "zhihu_view_images";
  return {
    name,
    register(server) {
      server.registerTool(name, {
        description: "批量查看知乎图片，按需传入正文或摘要图片列表中的 URL，一次最多 4 张。",
        inputSchema: z.object({
          urls: z.array(z.string().max(4096)).min(1).max(4).describe("要查看的知乎图片地址"),
        }),
        outputSchema,
      }, async ({ urls }) => {
        const downloads = await Promise.all(urls.map((url, index) => downloadImage(url, index + 1, fetchImage)));
        const structuredContent = { images: downloads.map(download => download.result) };
        const content: ContentBlock[] = [{ type: "text", text: JSON.stringify(structuredContent) }];
        for (const download of downloads) {
          if ("data" in download) {
            const { result, data } = download;
            content.push({ type: "text", text: `图片 ${result.index}` });
            content.push({ type: "image", mimeType: result.mimeType, data: data.toString("base64") });
          }
        }
        return { structuredContent, content };
      });
    },
  };
}
