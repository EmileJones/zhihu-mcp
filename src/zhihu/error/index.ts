import { AppError } from "../../error/index.js";

export type AccessCode =
  | "login_required" | "verification_required" | "access_restricted" | "rate_limited";

export class HomePageTimeoutError extends Error {
  override readonly name = "HomePageTimeoutError";
}

type ZhihuErrorCode = AccessCode | "browser_unavailable" | "unexpected_response" | "stalled" | "request_timeout"
  | "login_cancelled" | "qr_unavailable";

export class ZhihuError extends AppError<ZhihuErrorCode> {
  constructor(code: ZhihuErrorCode, message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = "ZhihuError";
  }
}
