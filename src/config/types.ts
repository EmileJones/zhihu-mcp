export interface AppConfig {
  readonly server: {
    readonly transport: "http" | "stdio";
    readonly host: string;
    readonly port: number;
    readonly apiKey?: string;
  };
  readonly browser: {
    readonly profileDir: string;
    readonly storageStatePath: string;
    readonly headed: boolean;
    readonly responseTimeoutMs: number;
  };
  readonly login: {
    readonly timeoutMs: number;
  };
  readonly pageCache: {
    readonly idleTtlMs: number;
    readonly maxPages: number;
    readonly taskTimeoutSeconds: number;
  };
}
