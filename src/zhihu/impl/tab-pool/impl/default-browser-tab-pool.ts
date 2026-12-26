import { checkDeadline, remainingTime, requestTimeout, type PageSession } from "../../browser/index.js";
import type { BrowserTabPool } from "../browser-tab-pool.js";
import type { ZhihuTab } from "../../pages/zhihu-tab.js";
import { PlaywrightZhihuTab } from "../../pages/impl/playwright-zhihu-tab.js";
import type { ZhihuClientOptions } from "../../../entity/client-options.js";
import { ZhihuError } from "../../../error/index.js";

type TabKey = string | symbol;
type Slot = {
  key: TabKey;
  tab: ZhihuTab;
  leased: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
};
type Request = {
  key: TabKey;
  deadlineMs: number;
  timer: ReturnType<typeof setTimeout>;
  slot?: Slot;
  resolve: (tab: ZhihuTab) => void;
  reject: (error: unknown) => void;
};

function poolUnavailable(): ZhihuError {
  return new ZhihuError("browser_unavailable", "The browser tab pool is closing");
}

export class DefaultBrowserTabPool implements BrowserTabPool {
  private readonly slots = new Map<TabKey, Slot>();
  private readonly idle = new Set<Slot>();
  private readonly waiting = new Set<Request>();
  private closing?: Promise<void>;

  constructor(
    private readonly browser: PageSession,
    private readonly config: Pick<ZhihuClientOptions["pageCache"], "maxPages" | "idleTtlMs">,
  ) {}

  acquire(key: TabKey, deadlineMs: number): Promise<ZhihuTab> {
    return new Promise((resolve, reject) => {
      if (this.closing) throw poolUnavailable();
      checkDeadline(deadlineMs);
      const request: Request = {
        key,
        deadlineMs,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.expire(request);
          this.dispatch();
        }, remainingTime(deadlineMs)),
      };
      this.waiting.add(request);
      this.dispatch();
    });
  }

  async release(tab: ZhihuTab): Promise<void> {
    if (this.closing) return;
    const slot = [...this.slots.values()].find(candidate => candidate.tab === tab);
    if (!slot?.leased || tab.status !== "open") return;
    slot.leased = false;
    this.idle.add(slot);
    this.scheduleExpiry(slot);
    this.dispatch();
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      for (const request of this.waiting) {
        this.remove(request);
        request.reject(poolUnavailable());
      }
      await Promise.allSettled([...this.slots.values()].map(slot => this.closeSlot(slot)));
      this.slots.clear();
      this.idle.clear();
    });
    return this.closing;
  }

  private dispatch(): void {
    if (this.closing) return;
    for (const request of this.waiting) {
      if (request.deadlineMs <= performance.now()) {
        this.expire(request);
        continue;
      }
      if (request.slot) continue;
      const slot = this.slots.get(request.key);
      if (slot) {
        if (!slot.leased && slot.tab.status === "open") this.assign(request, slot);
        continue;
      }
      if (this.slots.size < this.config.maxPages) {
        this.assign(request, this.createSlot(request.key));
        continue;
      }
      if ([...this.slots.values()].some(entry => entry.tab.status === "closing")) return;
      const oldest = this.idle.values().next().value;
      if (oldest) {
        void this.closeSlot(oldest).catch(error => {
          if (this.remove(request)) request.reject(error);
          this.dispatch();
        });
      }
      return;
    }
  }

  private createSlot(key: TabKey): Slot {
    const tab = new PlaywrightZhihuTab(this.browser, { blockMedia: true }, () => this.forget(slot));
    const slot: Slot = { key, tab, leased: false };
    this.slots.set(key, slot);
    return slot;
  }

  private assign(request: Request, slot: Slot): void {
    request.slot = slot;
    slot.leased = true;
    this.idle.delete(slot);
    clearTimeout(slot.idleTimer);
    void slot.tab.open().then(() => {
      if (request.deadlineMs <= performance.now()) {
        this.expire(request);
        return;
      }
      if (!this.remove(request)) return;
      if (slot.tab.status === "open" && !this.closing) {
        request.resolve(slot.tab);
      } else {
        request.reject(new ZhihuError("browser_unavailable", "The browser tab closed while being acquired"));
      }
    }, error => {
      if (this.remove(request)) request.reject(error);
      this.forget(slot);
    });
  }

  private expire(request: Request): void {
    if (!this.remove(request)) return;
    request.reject(requestTimeout());
    if (request.slot) void this.closeSlot(request.slot).catch(() => this.dispatch());
  }

  private remove(request: Request): boolean {
    clearTimeout(request.timer);
    return this.waiting.delete(request);
  }

  private scheduleExpiry(slot: Slot): void {
    slot.idleTimer = setTimeout(() => {
      if (this.slots.get(slot.key) === slot && this.idle.has(slot) && slot.tab.status === "open") {
        void this.closeSlot(slot).catch(() => this.dispatch());
      }
    }, this.config.idleTtlMs);
    slot.idleTimer.unref();
  }

  private async closeSlot(slot: Slot): Promise<void> {
    clearTimeout(slot.idleTimer);
    try {
      await slot.tab.close();
    } catch (error) {
      if (this.slots.get(slot.key) === slot && !this.closing) {
        slot.leased = false;
        this.idle.add(slot);
        this.scheduleExpiry(slot);
      }
      throw error;
    }
  }

  private forget(slot: Slot): void {
    if (this.slots.get(slot.key) !== slot) return;
    clearTimeout(slot.idleTimer);
    this.idle.delete(slot);
    this.slots.delete(slot.key);
    this.dispatch();
  }
}
