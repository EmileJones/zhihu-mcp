import { z } from "zod";
import type { McpTool } from "../../mcp/tool.js";
import { imageUrl } from "../utils/image-url.js";

const maxImageBytes = 2 * 1024 * 1024;
const imageTimeoutMs = 10_000;
const mimeTypeSchema = z.enum(["image/jpeg", "image/png", "image/gif", "image/webp"]);
type ImageMimeType = z.infer<typeof mimeTypeSchema>;

const failureMessages = {
  invalid_url: "请输入 HTTPS 知乎图片 CDN 地址。",
  redirect: "图片地址返回了重定向。",
  http_error: "图片服务器返回了 HTTP 错误。",
  unsupported_image: "图片格式不受支持或响应内容与格式不符。",
  too_large: "图片超过 2 MiB。",
  timeout: "下载图片超时。",
  download_failed: "下载图片失败。",
};

function hasImageSignature(data: Buffer, mimeType: ImageMimeType): boolean {
  switch (mimeType) {
    case "image/jpeg": return data.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/png": return data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/gif": return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("latin1"));
    case "image/webp": return data.subarray(0, 4).toString("latin1") === "RIFF" &&
      data.subarray(8, 12).toString("latin1") === "WEBP";
  }
}

async function downloadImage(url: string, fetchImage: typeof fetch) {
  const failure = (code: keyof typeof failureMessages) => ({ code, message: failureMessages[code] });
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
    return { mimeType: mime.data, data };
  } catch {
    return failure(signal.aborted ? "timeout" : "download_failed");
  } finally {
    void response?.body?.cancel().catch(() => undefined);
  }
}

export function viewImageTool(fetchImage: typeof fetch = fetch): McpTool {
  const name = "zhihu_view_image";
  return {
    name,
    register(server) {
      server.registerTool(name, {
        description: "查看一张知乎图片，传入正文或摘要图片列表中的 URL。",
        inputSchema: z.object({
          url: z.string().min(1).max(4096).describe("要查看的知乎图片地址"),
        }),
      }, async ({ url }) => {
        const download = await downloadImage(url, fetchImage);
        if ("code" in download) {
          return { isError: true, content: [{ type: "text", text: JSON.stringify(download) }] };
        }
        return {
          content: [{ type: "image", mimeType: download.mimeType, data: download.data.toString("base64") }],
        };
      });
    },
  };
}
