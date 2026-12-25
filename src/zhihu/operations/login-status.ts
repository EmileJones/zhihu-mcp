import { z } from "zod";
import { HomePageTimeout, ZhihuError } from "../error.js";
import type { HomePage } from "../pages/home-page.js";

const messages = {
  logged_in: "知乎首页显示账号菜单，且已读取第一条推荐帖的数据。",
  login_required: "当前会话未登录，请重新登录知乎。",
  verification_required: "知乎要求安全验证，请在浏览器中完成验证。",
  access_restricted: "知乎拒绝了访问（403），无法判断是否登录过期。",
  rate_limited: "知乎限制了访问频率（429），请稍后再检查。",
  unknown: "未能确认登录状态，请在浏览器中检查账号菜单和第一条推荐帖。",
};

export const loginStatusResult = z.object({
  status: z.enum(Object.keys(messages) as (keyof typeof messages)[]),
  message: z.string(),
});

export type LoginStatusResult = z.infer<typeof loginStatusResult>;

export function loginStatus(status: LoginStatusResult["status"]): LoginStatusResult {
  return { status, message: messages[status] };
}

export function loginCheckFailure(error: unknown): LoginStatusResult {
  if (error instanceof ZhihuError) {
    switch (error.code) {
      case "login_required":
      case "verification_required":
      case "access_restricted":
      case "rate_limited":
        return loginStatus(error.code);
      case "request_timeout":
        return { status: "unknown", message: "登录检查超时，未能确认会话状态。" };
    }
  }
  return loginStatus("unknown");
}

export async function inspectLogin(home: HomePage, timeout: number): Promise<LoginStatusResult> {
  let step = "等待知乎首页或账号菜单";
  try {
    if (!await home.hasSessionCookie()) return loginStatus("login_required");
    await home.open(timeout);
    if (!await home.waitForAccountMenu(timeout)) return loginStatus("unknown");
    step = "读取第一条推荐帖";
    const post = await home.openFirstRecommendation(timeout);
    return loginStatus(await post?.readDetail(timeout) ? "logged_in" : "unknown");
  } catch (error) {
    if (!(error instanceof HomePageTimeout)) throw error;
    return { status: "unknown", message: `${step}超时，未能确认登录状态。` };
  }
}
