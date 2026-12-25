import { errors, type Page, type Response } from "playwright";
import { ZhihuError } from "../zhihu/error.js";
import { zhihuOrigin } from "../zhihu/utils/urls.js";

export { ZhihuError } from "../zhihu/error.js";
export { zhihuOrigin } from "../zhihu/utils/urls.js";

export function checkStatus(status: number): void {
  if (status === 401) throw new ZhihuError("login_required", "Zhihu returned HTTP 401");
  if (status === 403) throw new ZhihuError("access_restricted", "Zhihu returned HTTP 403");
  if (status === 429) throw new ZhihuError("rate_limited", "Zhihu returned HTTP 429");
  if (status < 200 || status >= 300) {
    throw new ZhihuError("unexpected_response", `Zhihu returned HTTP ${status}`);
  }
}

export async function checkPage(page: Page, expectedOrigin = zhihuOrigin): Promise<void> {
  if (page.isClosed()) throw new ZhihuError("browser_unavailable", "The work page was closed");
  const url = new URL(page.url());
  if (/^\/(signin|signup)(\/|$)/.test(url.pathname)) {
    throw new ZhihuError("login_required", "Sign in to Zhihu in Chrome");
  }
  if (/^\/(captcha|account\/unhuman)(\/|$)/.test(url.pathname) ||
      /安全验证|访问受限|请求异常|人机验证/.test(await page.title())) {
    throw new ZhihuError("verification_required", "Zhihu requires verification in Chrome");
  }
  if (url.origin !== expectedOrigin) {
    throw new ZhihuError("unexpected_response", "Navigation left the Zhihu origin");
  }
}

export async function visit(
  page: Page,
  path: string,
  timeout: number,
  { waitForDocumentReload = false, origin = zhihuOrigin } = {},
): Promise<Response> {
  const target = `${origin}${path}`;
  let response: Response | null;
  let observedDocument: Response | undefined;
  let targetWasForbidden = false;
  let reloadedDocument: Response | undefined;
  const isMainDocument = (candidate: Response) =>
    candidate.request().isNavigationRequest() && candidate.frame() === page.mainFrame();
  const isReloadedDocument = (candidate: Response) =>
    candidate.status() === 200 && candidate.url() === target && isMainDocument(candidate);
  const observe = (candidate: Response) => {
    if (!isMainDocument(candidate) || new URL(candidate.url()).origin !== origin) return;
    observedDocument = candidate;
    if (waitForDocumentReload && candidate.url() === target) {
      if (candidate.status() === 403) targetWasForbidden = true;
      if (targetWasForbidden && candidate.status() === 200) reloadedDocument = candidate;
    }
  };
  page.on("response", observe);
  try {
    response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout,
    });
    if (!response) throw new ZhihuError("unexpected_response", "Navigation returned no document response");
    checkStatus(response.status());
  } catch (error) {
    if (targetWasForbidden) {
      if (reloadedDocument) return reloadedDocument;
      if (new URL(page.url()).origin === origin) await checkPage(page, origin);
      try {
        return await page.waitForResponse(isReloadedDocument, { timeout });
      } catch (waitError) {
        if (!(waitError instanceof errors.TimeoutError)) throw waitError;
        if (new URL(page.url()).origin === origin) await checkPage(page, origin);
        throw new ZhihuError("access_restricted", "Zhihu returned HTTP 403");
      }
    }
    if (observedDocument && observedDocument.status() >= 400) checkStatus(observedDocument.status());
    if (error instanceof errors.TimeoutError) throw new ZhihuError("stalled", "Timed out waiting for Zhihu");
    throw error;
  } finally {
    page.off("response", observe);
  }
  await checkPage(page, origin);
  return response;
}

export async function afterResponse(
  page: Page,
  path: string,
  match: (params: URLSearchParams) => boolean,
  action: () => Promise<unknown>,
  timeout: number,
): Promise<Response> {
  try {
    const [response, performed] = await Promise.allSettled([
      page.waitForResponse(candidate => {
        const url = new URL(candidate.url());
        return candidate.request().method() === "GET" && url.origin === zhihuOrigin &&
          url.pathname === path && match(url.searchParams);
      }, { timeout }),
      Promise.resolve().then(action),
    ]);
    if (response.status === "fulfilled") checkStatus(response.value.status());
    if (performed.status === "rejected") throw performed.reason;
    if (response.status === "rejected") throw response.reason;
    await checkPage(page);
    return response.value;
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      await checkPage(page);
      throw new ZhihuError("stalled", "Timed out waiting for Zhihu");
    }
    throw error;
  }
}

export async function scrollPage(page: Page, inComments = false): Promise<void> {
  const point = await page.evaluate(inPanel => {
    if (!inPanel) return { x: innerWidth * 0.45, y: innerHeight * 0.7 };
    const panels = [...document.querySelectorAll<HTMLElement>("body *")].reverse();
    const panel = panels.find(element => {
      const rect = element.getBoundingClientRect();
      return rect.width >= 250 && rect.height >= 250 && rect.right > innerWidth / 2 &&
        element.scrollHeight > element.clientHeight + 30 && /auto|scroll/.test(getComputedStyle(element).overflowY);
    });
    if (!panel) return null;
    const rect = panel.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, inComments);
  if (!point) throw new ZhihuError("stalled", "No scrollable comment panel was found");
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, 3000);
}
