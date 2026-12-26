import type { ZhihuResultCacheOptions } from "../../../entity/client-options.js";
import type { ZhihuCacheEntries, ZhihuResultCache } from "../result-cache.js";

const defaultMaxBytes = 32 * 1024 * 1024;
const defaultTtlMs = 10 * 60 * 1_000;
const maxTimerDuration = 2_147_483_647;

type CacheEntry = {
  readonly snapshot: ZhihuCacheEntries[keyof ZhihuCacheEntries];
  readonly bytes: number;
  readonly expiresAt: number;
};

export class MemoryZhihuResultCache implements ZhihuResultCache {
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CacheEntry>();
  private bytes = 0;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor({ maxBytes = defaultMaxBytes, ttlMs = defaultTtlMs }: ZhihuResultCacheOptions = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError("Result cache maxBytes must be a positive safe integer");
    }
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > maxTimerDuration) {
      throw new RangeError("Result cache ttlMs must be a positive timer duration");
    }
    this.maxBytes = maxBytes;
    this.ttlMs = ttlMs;
  }

  get<K extends keyof ZhihuCacheEntries>(kind: K, id: string): ZhihuCacheEntries[K] | undefined {
    const key = `${kind}:${id}`;
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= performance.now()) {
      this.remove(key, entry);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return structuredClone(entry.snapshot) as ZhihuCacheEntries[K];
  }

  set<K extends keyof ZhihuCacheEntries>(kind: K, id: string, value: ZhihuCacheEntries[K]): void {
    if (this.closed) return;
    const bytes = Buffer.byteLength(JSON.stringify(value));
    this.delete(kind, id);
    if (bytes > this.maxBytes) return;
    const now = performance.now();
    if (this.bytes + bytes > this.maxBytes) this.removeExpired(now);
    for (const [key, entry] of this.entries) {
      if (this.bytes + bytes <= this.maxBytes) break;
      this.remove(key, entry);
    }
    this.entries.set(`${kind}:${id}`, { snapshot: structuredClone(value), bytes, expiresAt: now + this.ttlMs });
    this.bytes += bytes;
    this.scheduleExpiry(this.ttlMs);
  }

  delete(kind: keyof ZhihuCacheEntries, id: string): void {
    const key = `${kind}:${id}`;
    const entry = this.entries.get(key);
    if (entry) this.remove(key, entry);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    this.entries.clear();
    this.bytes = 0;
  }

  private remove(key: string, entry: CacheEntry): void {
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }

  private removeExpired(now: number): number {
    let nextExpiry = Infinity;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.remove(key, entry);
      else nextExpiry = Math.min(nextExpiry, entry.expiresAt);
    }
    return nextExpiry;
  }

  private scheduleExpiry(delayMs: number): void {
    if (this.expiryTimer || !Number.isFinite(delayMs)) return;
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = undefined;
      const now = performance.now();
      this.scheduleExpiry(this.removeExpired(now) - now);
    }, Math.min(maxTimerDuration, Math.max(1, Math.ceil(delayMs))));
    this.expiryTimer.unref();
  }
}
