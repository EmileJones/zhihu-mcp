import { pageStopReason, type ListSnapshot, type PageQuery, type PageResult, type PageStopReason } from "../../entity/pagination.js";
import { ZhihuError } from "../../error/index.js";

export class PaginatedResults<Item> {
  private readonly items: Item[] = [];
  private readonly positions = new Map<string, number>();
  end = false;

  constructor(private readonly key: (item: Item) => string) {}

  get count(): number {
    return this.items.length;
  }

  append(incoming: Item[], merge?: (current: Item, next: Item) => Item): number {
    const previousCount = this.items.length;
    for (const item of incoming) {
      const key = this.key(item);
      const position = this.positions.get(key);
      if (position !== undefined) {
        if (merge) this.items[position] = merge(this.items[position], item);
      } else {
        this.positions.set(key, this.items.length);
        this.items.push(item);
      }
    }
    return this.items.length - previousCount;
  }

  snapshot(): ListSnapshot<Item> {
    return { items: this.items.slice(), end: this.end };
  }

  read(query: Required<PageQuery>, reason?: PageStopReason): PageResult<Item> {
    return sliceList(this.items, this.end, query, reason);
  }
}

export function sliceList<Item>(
  source: readonly Item[], end: boolean, query: Required<PageQuery>, reason?: PageStopReason,
): PageResult<Item> {
  const items = source.slice(query.offset, query.offset + query.limit);
  const hasBuffered = source.length > query.offset + items.length;
  return {
    items,
    page: {
      ...query, cachedCount: source.length, hasMore: hasBuffered ? true : end ? false : null,
      stopReason: reason ?? (end && !hasBuffered ? "end" : "limit"),
    },
  };
}

export async function fillPage<Item>(
  collection: PaginatedResults<Item>,
  query: Required<PageQuery>,
  load: () => Promise<number>,
  stopFor: (error: unknown) => PageStopReason,
): Promise<PageResult<Item>> {
  if (collection.end) return collection.read(query);
  if (query.offset > collection.count) return collection.read(query, "offset_not_loaded");
  const targetCount = query.offset + query.limit;
  let emptyBatches = 0;
  while (!collection.end && collection.count < targetCount) {
    try {
      emptyBatches = await load() > 0 ? 0 : emptyBatches + 1;
    } catch (error) {
      const reason = stopFor(error);
      if (reason !== "stalled") return collection.read(query, reason);
      emptyBatches++;
    }
    if (!collection.end && emptyBatches >= 2) return collection.read(query, "stalled");
  }
  return collection.read(query);
}

export function emptyPage<Item>(query: Required<PageQuery>, stopReason: PageStopReason): PageResult<Item> {
  return { items: [], page: { ...query, cachedCount: 0, hasMore: null, stopReason } };
}

export function readCached<Item>(
  results: PaginatedResults<Item>, query: Required<PageQuery>, stop?: PageStopReason,
): PageResult<Item> {
  if (results.end || results.count >= query.offset + query.limit) return results.read(query);
  if (query.offset > results.count) return results.read(query, "offset_not_loaded");
  return results.read(query, stop ?? "continuation_unavailable");
}

function isAccessStop(reason: PageStopReason): boolean {
  return ["login_required", "verification_required", "access_restricted", "rate_limited"].includes(reason);
}

export async function readPageList<Item>(
  entry: { results: PaginatedResults<Item>; stop?: PageStopReason },
  query: Required<PageQuery>, canContinue: boolean, load: () => Promise<number>,
): Promise<PageResult<Item>> {
  if (!canContinue || entry.stop) return readCached(entry.results, query, entry.stop);
  const result = await fillPage(entry.results, query, load, pageStop);
  if (isAccessStop(result.page.stopReason)) entry.stop = result.page.stopReason;
  return result;
}

export function pageStop(error: unknown): PageStopReason {
  if (error instanceof ZhihuError) {
    const reason = pageStopReason.safeParse(error.code);
    if (reason.success) return reason.data;
  }
  throw error;
}
