export class AppError<Code extends string = string> extends Error {
  constructor(readonly code: Code, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AppError";
  }
}
