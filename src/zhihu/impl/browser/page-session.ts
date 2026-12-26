import type { Page } from "playwright";
import type { PageOptions, PageState } from "./entity/page.js";

export interface PageSession {
  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>, timeoutSeconds?: number): Promise<T>;
  createPage(onClose?: () => void, options?: PageOptions): Promise<string>;
  closePage(id: string): Promise<void>;
}
