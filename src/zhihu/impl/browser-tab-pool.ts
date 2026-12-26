import { checkDeadline, remainingTime, requestTimeout, type PageSession } from "./browser/index.js";
import { ZhihuError } from "../error/index.js";
import type { ZhihuClientOptions } from "../entity/client-options.js";

export type BrowserTabLease<Data> = {
  readonly id: Promise<string>;
  readonly data: Partial<Data>;
};

type Slot<Data> = BrowserTabLease<Data> & {
  active: number;
  timer?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
};

type Request<Key, Data> = {
  key: Key;
  create: boolean;
  deadlineMs?: number;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (page?: BrowserTabLease<Data>) => void;
  reject: (error: unknown) => void;
};

export class BrowserTabPool<Key, Data> {
  private readonly slots = new Map<Key, Slot<Data>>();
  private readonly idle = new Map<Key, Slot<Data>>();
  private readonly waiting = new Set<Request<Key, Data>>();
  private closing?: Promise<void>;

  constructor(
    private readonly browser: Pick<PageSession, "createPage" | "closePage">,
    private readonly config: ZhihuClientOptions["pageCache"],
  ) {}

  acquire(key: Key, create: true, timeoutSeconds?: number): Promise<BrowserTabLease<Data>>;
  acquire(key: Key, create: boolean, timeoutSeconds?: number): Promise<BrowserTabLease<Data> | undefined>;
  acquire(key: Key, create: boolean, timeoutSeconds?: number): Promise<BrowserTabLease<Data> | undefined> {
    const deadlineMs = timeoutSeconds === undefined ? undefined : performance.now() + timeoutSeconds * 1_000;
    return new Promise((resolve, reject) => {
      this.checkOpen();
      const request: Request<Key, Data> = { key, create, deadlineMs, resolve, reject };
      if (deadlineMs !== undefined) {
        checkDeadline(deadlineMs);
        request.timer = setTimeout(() => {
          if (this.remove(request)) {
            reject(requestTimeout());
            this.dispatch();
          }
        }, remainingTime(deadlineMs));
      }
      this.waiting.add(request);
      this.dispatch();
    });
  }

  async release(key: Key, page: BrowserTabLease<Data>, keep: boolean): Promise<void> {
    const slot = this.slots.get(key);
    if (slot !== page || this.closing) return;
    slot.active--;
    if (slot.active === 0) {
      if (keep) {
        this.idle.set(key, slot);
        this.scheduleExpiry(key, slot);
      } else {
        await this.closeSlot(key, slot).catch(() => undefined);
      }
    }
    this.dispatch();
  }

  checkOpen(): void {
    if (this.closing) throw new ZhihuError("browser_unavailable", "Zhihu client is closing");
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      for (const request of this.waiting) {
        this.remove(request);
        request.reject(new ZhihuError("browser_unavailable", "Zhihu client is closing"));
      }
      await Promise.allSettled([...this.slots].map(([key, slot]) => slot.closing ?? this.closeSlot(key, slot)));
      this.slots.clear();
      this.idle.clear();
    });
    return this.closing;
  }

  private dispatch(): void {
    if (this.closing) return;
    for (const request of this.waiting) {
      if (request.deadlineMs !== undefined && request.deadlineMs <= performance.now()) {
        this.remove(request);
        request.reject(requestTimeout());
        continue;
      }
      let slot = this.slots.get(request.key);
      if (slot?.closing) return;
      if (slot && slot.active === 0 && !this.idle.has(request.key)) {
        if (!request.create) slot = undefined;
        else return;
      }
      if (!slot && request.create) {
        if (this.slots.size >= this.config.maxPages) {
          if ([...this.slots.values()].some(page => page.closing)) return;
          const oldest = this.idle.entries().next().value;
          if (oldest) {
            void this.closeSlot(...oldest).catch(error => {
              if (this.remove(request)) request.reject(error);
              this.dispatch();
            });
          }
          return;
        }
        slot = this.createSlot(request.key);
      }
      if (slot) {
        this.idle.delete(request.key);
        clearTimeout(slot.timer);
        slot.active++;
      }
      this.remove(request);
      request.resolve(slot);
    }
  }

  private remove(request: Request<Key, Data>): boolean {
    clearTimeout(request.timer);
    return this.waiting.delete(request);
  }

  private createSlot(key: Key): Slot<Data> {
    const slot: Slot<Data> = {
      active: 0,
      data: {},
      id: Promise.resolve().then(() => this.browser.createPage(() => this.forget(key, slot), { blockMedia: true })).catch(error => {
        this.forget(key, slot);
        throw error;
      }),
    };
    this.slots.set(key, slot);
    return slot;
  }

  private scheduleExpiry(key: Key, slot: Slot<Data>): void {
    slot.timer = setTimeout(() => {
      if (this.slots.get(key) === slot && slot.active === 0 && !slot.closing) {
        void this.closeSlot(key, slot).catch(() => this.dispatch());
      }
    }, this.config.idleTtlMs);
    slot.timer.unref();
  }

  private closeSlot(key: Key, slot: Slot<Data>): Promise<void> {
    clearTimeout(slot.timer);
    slot.closing = slot.id.then(id => this.browser.closePage(id)).then(() => {
      this.forget(key, slot);
    }).catch(error => {
      slot.closing = undefined;
      if (this.slots.get(key) === slot && !this.closing) this.scheduleExpiry(key, slot);
      throw error;
    });
    return slot.closing;
  }

  private forget(key: Key, slot: Slot<Data>): void {
    if (this.slots.get(key) !== slot) return;
    clearTimeout(slot.timer);
    this.idle.delete(key);
    this.slots.delete(key);
    this.dispatch();
  }
}
