import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import type { Response } from "playwright";
import { ZhihuError } from "../../browser/page.js";
import { imageUrl } from "./image-url.js";

export type RecordData = Record<string, unknown>;

export function record(value: unknown): RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as RecordData : {};
}

export function rows(value: unknown): RecordData[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function id(value: unknown): string | undefined {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return undefined;
}

export function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function date(value: unknown): string | undefined {
  const seconds = count(value);
  if (seconds === undefined || seconds > 8_640_000_000_000) return undefined;
  return new Date(seconds * 1000).toISOString();
}

export function parseJson(raw: string): RecordData {
  try {
    return record(JSON.parse(raw, (_key, value: unknown, context?: { source?: string }) => {
      if (typeof value === "number" && !Number.isSafeInteger(value) &&
          context?.source && /^-?\d+$/.test(context.source)) return context.source;
      return value;
    }));
  } catch {
    throw new ZhihuError("unexpected_response", "Zhihu returned invalid JSON");
  }
}

type ChildNode = DefaultTreeAdapterTypes.ChildNode;
const blocks = new Set(["article", "div", "p", "pre", "li", "blockquote", "h1", "h2", "h3", "tr"]);

export function parseRichText(html: string) {
  const images: { index: number; url: string | null }[] = [];

  function renderText(node: ChildNode): string {
    if ("value" in node) return node.value;
    if (!("tagName" in node) || ["script", "style", "noscript"].includes(node.tagName)) return "";
    if (node.tagName === "br") return "\n";
    if (node.tagName === "img") {
      const index = images.length + 1;
      let url: string | null = null;
      for (const name of ["data-original", "data-actualsrc", "src"]) {
        const value = node.attrs.find(attr => attr.name === name)?.value;
        if (value && (url = imageUrl(value))) break;
      }
      images.push({ index, url });
      const caption = node.attrs.find(attr => attr.name === "alt")?.value.trim();
      return caption ? `[图片${index}：${caption}]` : `[图片${index}]`;
    }
    const body = node.childNodes.map(renderText).join("");
    return blocks.has(node.tagName) ? `\n${body}\n` : body;
  }

  return { text: parseFragment(html).childNodes.map(renderText).join("").trim(), images };
}

export function htmlToText(html: string): string {
  return parseRichText(html).text;
}

function initialScript(nodes: ChildNode[]): string | undefined {
  for (const node of nodes) {
    if (!("tagName" in node)) continue;
    if (node.tagName === "script" && node.attrs.some(attr => attr.name === "id" && attr.value === "js-initialData")) {
      return node.childNodes.map(child => "value" in child ? child.value : "").join("");
    }
    const nested = initialScript(node.childNodes);
    if (nested !== undefined) return nested;
  }
}

async function responseText(response: Response, timeout: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      response.text(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ZhihuError(
          "stalled", "Timed out reading Zhihu response",
        )), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function initialState(response: Response, timeout: number): Promise<RecordData> {
  const script = initialScript(parseFragment(await responseText(response, timeout)).childNodes);
  const state = script && parseJson(script).initialState;
  if (!state || typeof state !== "object") {
    throw new ZhihuError("unexpected_response", "Zhihu HTML did not contain its initial data");
  }
  return record(state);
}

export async function listPayload(response: Response, timeout: number) {
  const contentType = response.headers()["content-type"] ?? "";
  if (!contentType.includes("json")) {
    throw new ZhihuError("unexpected_response", "Expected a JSON list response from Zhihu");
  }
  const payload = parseJson(await responseText(response, timeout));
  const paging = record(payload.paging);
  if (paging.need_force_login) throw new ZhihuError("login_required", "Zhihu requested sign-in");
  if (!Array.isArray(payload.data)) {
    throw new ZhihuError("unexpected_response", "Zhihu response lacked a result list");
  }
  return { data: rows(payload.data), end: paging.is_end === true, payload };
}
