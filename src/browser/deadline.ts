import { ZhihuError } from "../zhihu/error.js";

export function requestTimeout(): ZhihuError {
  return new ZhihuError("request_timeout", "The browser task timed out");
}

export function remainingTime(deadlineMs: number): number {
  return Math.ceil(deadlineMs - performance.now());
}

export function checkDeadline(deadlineMs: number): void {
  if (deadlineMs <= performance.now()) throw requestTimeout();
}

export async function beforeDeadline<T>(work: Promise<T>, deadlineMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(requestTimeout()), remainingTime(deadlineMs));
    });
    const result = await Promise.race([work, timeout]);
    checkDeadline(deadlineMs);
    return result;
  } finally {
    clearTimeout(timer);
  }
}
