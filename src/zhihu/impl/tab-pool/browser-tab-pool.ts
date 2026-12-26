import type { ZhihuTab } from "../pages/zhihu-tab.js";

export interface BrowserTabPool {
  /** The deadline uses the same monotonic clock as performance.now(). */
  acquire(key: string | symbol, deadlineMs: number): Promise<ZhihuTab>;
  release(tab: ZhihuTab): Promise<void>;
  close(): Promise<void>;
}
