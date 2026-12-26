import { AppError } from "../../../../error/index.js";

export class BrowserError extends AppError<"browser_unavailable" | "request_timeout"> {
  constructor(code: "browser_unavailable" | "request_timeout", message: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = "BrowserError";
  }
}
