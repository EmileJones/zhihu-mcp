import { z } from "zod";

export const checkLoginInput = z.strictObject({});

export const loginStatusResult = z.object({
  status: z.enum([
    "logged_in", "login_required", "verification_required",
    "access_restricted", "rate_limited", "unknown",
  ]),
  message: z.string(),
});

export type LoginStatusResult = z.infer<typeof loginStatusResult>;

export interface LoginOptions {
  storageStatePath: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onNavigationIssue?: (status: number | undefined) => void;
}

export type LoginQrCode = {
  mimeType: "image/png";
  data: Buffer;
};

export interface QrLoginOptions extends LoginOptions {
  onQrCode: (image: LoginQrCode) => void | Promise<void>;
}

export interface ManualHomeCheckOptions {
  storageStatePath: string;
  signal?: AbortSignal;
  onNavigation?: (status: number | undefined) => void;
}
