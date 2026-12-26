import { errors } from "playwright";
import { signInPage } from "../../constant/pages.js";
import { zhihuOrigin } from "../../constant/site.js";
import type { ZhihuSignInPage } from "../page.js";
import { ZhihuError } from "../../../error/index.js";
import { checkPage, hasSessionCookie } from "../../utils/browser-page.js";
import type { ZhihuTab } from "../../zhihu-tab.js";

export class SignInPage implements ZhihuSignInPage {
  readonly kind = "sign-in";

  constructor(private readonly tab: ZhihuTab) {}

  open(timeout: number): Promise<number | undefined> {
    return this.tab.navigate(this, async page => {
      const response = await page.goto(`${zhihuOrigin}${signInPage.path}`, { waitUntil: "domcontentloaded", timeout })
        .catch(() => undefined);
      return response?.status();
    });
  }

  isLoggedIn(): Promise<boolean> {
    return this.tab.runDuringSignIn(this, async page => {
      if (!hasSessionCookie(await page.context().cookies(zhihuOrigin))) return false;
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
    });
  }

  captureQrCode(): Promise<Buffer | undefined> {
    return this.tab.runDuringSignIn(this, async page => {
      const url = page.url();
      if (new URL(url).origin !== zhihuOrigin) return undefined;
      const canvas = page.locator(signInPage.qrCanvas);
      try {
        if (await canvas.isVisible()) return await canvas.screenshot({ timeout: 1_500 });
      } catch (error) {
        if (!(error instanceof errors.TimeoutError) && page.url() === url && !page.isClosed()) throw error;
      }
    });
  }
}
