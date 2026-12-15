import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchChromium } from "./chromium.js";
import { ZhihuError } from "./page.js";
import { loadStorageState, writeStorageState } from "./storage-state.js";

export interface PageSession {
  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>): Promise<T>;
  createPage(onClose?: () => void): Promise<string>;
  closePage(id: string): Promise<void>;
}

export interface PageState {
  readonly revision: number;
}

export class BrowserSession implements PageSession {
  private readonly pages = new Map<string, { page: Page; state: PageState }>();
  private queue: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;

  private constructor(
    private readonly browser: Browser,
    private readonly context: BrowserContext,
  ) {}

  static async launch(storageStatePath: string | undefined, headed: boolean): Promise<BrowserSession> {
    const browser = await launchChromium(headed);
    try {
      const context = await this.createContext(browser, storageStatePath);
      return new BrowserSession(browser, context);
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  }

  private static async createContext(browser: Browser, storageStatePath?: string): Promise<BrowserContext> {
    const storageState = await loadStorageState(storageStatePath);
    try {
      return await browser.newContext({ viewport: null, storageState });
    } catch (error) {
      if (storageState) {
        throw new ZhihuError("browser_unavailable", "Could not restore the saved browser state. Run npm run login again.");
      }
      throw error;
    }
  }

  saveStorageState(path: string): Promise<void> {
    return this.enqueue(async () => {
      const state = await this.context.storageState({ indexedDB: true });
      await writeStorageState(path, state);
    });
  }

  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>): Promise<T> {
    return this.enqueue(() => {
      const entry = this.pages.get(id);
      if (!entry || entry.page.isClosed()) {
        throw new ZhihuError("browser_unavailable", "The work page was closed or is unavailable");
      }
      return task(entry.page, entry.state);
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      if (this.closing || !this.browser.isConnected()) {
        throw new ZhihuError("browser_unavailable", "Chrome is unavailable");
      }
      try {
        return await task();
      } catch (error) {
        if (!this.browser.isConnected()) {
          throw new ZhihuError("browser_unavailable", "Chrome disconnected");
        }
        throw error;
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  createPage(onClose?: () => void): Promise<string> {
    return this.enqueue(async () => {
      const page = await this.context.newPage();
      if (this.closing) {
        await page.close();
        throw new ZhihuError("browser_unavailable", "Chrome connection is closing");
      }
      const id = randomUUID();
      const state = { revision: 0 };
      page.on("framenavigated", frame => {
        if (frame === page.mainFrame()) state.revision++;
      });
      this.pages.set(id, { page, state });
      page.once("close", () => {
        this.pages.delete(id);
        onClose?.();
      });
      return id;
    });
  }

  closePage(id: string): Promise<void> {
    if (this.closing || !this.pages.has(id)) return Promise.resolve();
    return this.enqueue(async () => {
      const page = this.pages.get(id)?.page;
      if (page && !page.isClosed()) await page.close();
    });
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await Promise.allSettled([...this.pages.values()].map(({ page }) => page.close()));
      await this.queue;
      if (this.browser.isConnected()) await this.browser.close();
    });
    return this.closing;
  }
}
