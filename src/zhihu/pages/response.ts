import { errors, type Response } from "playwright";
import { pageStop } from "../entity/pagination.js";
import { ZhihuError } from "../error.js";
import { parseInitialState, parseListPayload } from "../utils/parse.js";

export function normalizePageTimeout(error: unknown): unknown {
  return error instanceof errors.TimeoutError ? new ZhihuError("stalled", error.message) : error;
}

export function pageStopFromBrowser(error: unknown) {
  return pageStop(normalizePageTimeout(error));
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

export async function initialState(response: Response, timeout: number) {
  return parseInitialState(await responseText(response, timeout));
}

export async function listPayload(response: Response, timeout: number) {
  if (!response.headers()["content-type"]?.includes("json")) {
    throw new ZhihuError("unexpected_response", "Expected a JSON list response from Zhihu");
  }
  return parseListPayload(await responseText(response, timeout));
}
