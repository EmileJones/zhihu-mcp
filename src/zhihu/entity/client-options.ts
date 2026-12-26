export interface ZhihuClientOptions {
  readonly browser: {
    readonly storageStatePath?: string;
    readonly headed: boolean;
    readonly responseTimeoutMs: number;
  };
  readonly pageCache: {
    readonly idleTtlMs: number;
    readonly maxPages: number;
    readonly taskTimeoutSeconds: number;
  };
  readonly resultCache?: ZhihuResultCacheOptions;
}

export interface ZhihuResultCacheOptions {
  readonly maxBytes?: number;
  readonly ttlMs?: number;
}
