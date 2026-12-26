import type { Page } from "playwright";

export type PageOptions = { blockMedia?: boolean };

export interface PageSession {
  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>, timeoutSeconds?: number): Promise<T>;
  createPage(onClose?: () => void, options?: PageOptions): Promise<string>;
  closePage(id: string): Promise<void>;
}

export interface PageState {
  readonly revision: number;
}
