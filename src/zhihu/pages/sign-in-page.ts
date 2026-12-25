import { errors, type Page } from "playwright";
import { checkPage, zhihuOrigin } from "../../browser/page.js";
import { ZhihuError } from "../error.js";
import type { WorkPage } from "./work-page.js";

export async function hasSessionCookie(page: Page): Promise<boolean> {
  const cookies = await page.context().cookies(zhihuOrigin);
  return cookies.some(cookie => cookie.name === "z_c0" && cookie.value !== "");
}

export class SignInPage {
  constructor(private readonly work: WorkPage) {}

  open(timeout: number): Promise<number | undefined> {
    return this.work.transition(this, async () => {
      const response = await this.work.page.goto(`${zhihuOrigin}/signin`, { waitUntil: "domcontentloaded", timeout });
      return response?.status();
    });
  }

  async isLoggedIn(): Promise<boolean> {
    const page = this.work.page;
    if (!await hasSessionCookie(page)) return false;
    const url = page.url();
    try {
      await checkPage(page);
    } catch (error) {
      if (page.url() !== url) return false;
      if (error instanceof ZhihuError && ["login_required", "verification_required", "unexpected_response"]
        .includes(error.code)) return false;
      throw error;
    }
    return page.url() === url;
  }

  async captureQrCode(): Promise<Buffer | undefined> {
    const page = this.work.page;
    const url = page.url();
    if (new URL(url).origin !== zhihuOrigin) return undefined;
    const canvas = page.locator("canvas.Qrcode-qrcode");
    try {
      if (await canvas.isVisible()) return await canvas.screenshot({ timeout: 1_500 });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError) && page.url() === url && !page.isClosed()) throw error;
    }
  }
}
