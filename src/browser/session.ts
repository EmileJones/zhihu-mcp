import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchChromium } from "./chromium.js";
import { checkDeadline, remainingTime, requestTimeout } from "./deadline.js";
import { ZhihuError } from "./page.js";
import { loadStorageState, writeStorageState } from "./storage-state.js";

type PageOptions = { blockMedia?: boolean };

export interface PageSession {
  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>, timeoutSeconds?: number): Promise<T>;
  createPage(onClose?: () => void, options?: PageOptions): Promise<string>;
  closePage(id: string): Promise<void>;
}

export interface PageState {
  readonly revision: number;
}

type OperationQueue = { tail: Promise<unknown> };
type PageOperation = { run(): Promise<void>; reject(error: unknown): void };
type ManagedPage = {
  page: Page;
  state: PageState;
  waiting: Set<PageOperation>;
  active: boolean;
  unavailable: boolean;
  closing?: Promise<void>;
};

function pageUnavailable(): ZhihuError {
  return new ZhihuError("browser_unavailable", "The work page was closed or is unavailable");
}

export class BrowserSession implements PageSession {
  private readonly pages = new Map<string, ManagedPage>();
  private readonly sessionQueue: OperationQueue = { tail: Promise.resolve() };
  private readonly pending = new Set<Promise<unknown>>();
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
    return this.enqueue(this.sessionQueue, async () => {
      const state = await this.context.storageState({ indexedDB: true });
      await writeStorageState(path, state);
    });
  }

  withPage<T>(id: string, task: (page: Page, state: PageState) => Promise<T>, timeoutSeconds?: number): Promise<T> {
    const entry = this.pages.get(id);
    if (!entry || entry.unavailable) return Promise.reject(pageUnavailable());
    const deadlineMs = timeoutSeconds === undefined ? undefined : performance.now() + timeoutSeconds * 1_000;
    return this.enqueuePage(entry, () => task(entry.page, entry.state), deadlineMs);
  }

  private enqueuePage<T>(entry: ManagedPage, task: () => Promise<T>, deadlineMs?: number): Promise<T> {
    const result = new Promise<T>((resolve, reject) => {
      this.checkAvailable();
      if (deadlineMs !== undefined) checkDeadline(deadlineMs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const operation: PageOperation = {
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
        run: async () => {
          try {
            this.checkAvailable();
            if (entry.unavailable || entry.page.isClosed()) throw pageUnavailable();
            if (deadlineMs !== undefined) checkDeadline(deadlineMs);
          } catch (error) {
            operation.reject(error);
            return;
          }
          try {
            const value = await task();
            if (deadlineMs !== undefined) checkDeadline(deadlineMs);
            resolve(value);
          } catch (error) {
            if (deadlineMs !== undefined && deadlineMs <= performance.now()) {
              expire();
            } else {
              reject(this.browser.isConnected() ? error : pageUnavailable());
            }
          } finally {
            clearTimeout(timer);
          }
        },
      };
      const expire = () => {
        operation.reject(requestTimeout());
        if (entry.waiting.delete(operation) || entry.unavailable) return;
        entry.unavailable = true;
        this.rejectWaiting(entry);
        void this.closeManagedPage(entry).catch(() => undefined);
      };
      entry.waiting.add(operation);
      if (deadlineMs !== undefined) timer = setTimeout(expire, remainingTime(deadlineMs));
      this.runNext(entry);
    });
    this.track(result);
    return result;
  }

  private runNext(entry: ManagedPage): void {
    if (entry.active || entry.closing || entry.unavailable) return;
    const operation = entry.waiting.values().next().value;
    if (!operation) return;
    entry.waiting.delete(operation);
    entry.active = true;
    void Promise.resolve().then(operation.run).then(() => {
      entry.active = false;
      this.runNext(entry);
    });
  }

  private rejectWaiting(entry: ManagedPage): void {
    for (const operation of entry.waiting) operation.reject(pageUnavailable());
    entry.waiting.clear();
  }

  private checkAvailable(): void {
    if (this.closing || !this.browser.isConnected()) {
      throw new ZhihuError("browser_unavailable", "Chrome is unavailable");
    }
  }

  private enqueue<T>(queue: OperationQueue, task: () => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(new ZhihuError("browser_unavailable", "Chrome is unavailable"));
    }
    const result = queue.tail.then(async () => {
      this.checkAvailable();
      try {
        return await task();
      } catch (error) {
        if (!this.browser.isConnected()) {
          throw new ZhihuError("browser_unavailable", "Chrome disconnected");
        }
        throw error;
      }
    });
    queue.tail = this.track(result);
    return result;
  }

  private track(result: Promise<unknown>): Promise<unknown> {
    const settled = result.catch(() => undefined);
    this.pending.add(settled);
    void settled.then(() => this.pending.delete(settled));
    return settled;
  }

  createPage(onClose?: () => void, { blockMedia = false }: PageOptions = {}): Promise<string> {
    return this.enqueue(this.sessionQueue, async () => {
      const page = await this.context.newPage();
      if (blockMedia) {
        try {
          await page.route("**/*", route => {
            const type = route.request().resourceType();
            return type === "image" || type === "media" ? route.abort() : route.fallback();
          });
        } catch (error) {
          await page.close().catch(() => undefined);
          throw error;
        }
      }
      if (this.closing) {
        await page.close();
        throw new ZhihuError("browser_unavailable", "Chrome connection is closing");
      }
      const id = randomUUID();
      const state = { revision: 0 };
      page.on("framenavigated", frame => {
        if (frame === page.mainFrame()) state.revision++;
      });
      const entry: ManagedPage = { page, state, waiting: new Set(), active: false, unavailable: false };
      this.pages.set(id, entry);
      page.once("close", () => {
        entry.unavailable = true;
        this.pages.delete(id);
        this.rejectWaiting(entry);
        onClose?.();
      });
      return id;
    });
  }

  closePage(id: string): Promise<void> {
    const entry = this.pages.get(id);
    if (this.closing || !entry) return Promise.resolve();
    if (entry.closing || entry.unavailable) return this.closeManagedPage(entry);
    return this.enqueuePage(entry, () => this.closeManagedPage(entry)).catch(error => {
      if (!entry.page.isClosed()) throw error;
    });
  }

  private closeManagedPage(entry: ManagedPage): Promise<void> {
    entry.closing ??= entry.page.close().catch(error => {
      entry.closing = undefined;
      throw error;
    });
    return entry.closing;
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      await Promise.allSettled([...this.pages.values()].map(entry => this.closeManagedPage(entry)));
      await Promise.all(this.pending);
      if (this.browser.isConnected()) await this.browser.close();
    });
    return this.closing;
  }
}
