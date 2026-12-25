export type AccessCode =
  | "login_required" | "verification_required" | "access_restricted" | "rate_limited";

export class HomePageTimeout extends Error {}

export class ZhihuError extends Error {
  constructor(
    readonly code: AccessCode | "browser_unavailable" | "unexpected_response" | "stalled" | "request_timeout",
    message: string,
  ) {
    super(message);
    this.name = "ZhihuError";
  }
}
