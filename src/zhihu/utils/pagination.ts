import type { PageQuery, PageResult, PageStopReason } from "../entity/pagination.js";

export class Collection<Item> {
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

  read(query: Required<PageQuery>, reason?: PageStopReason): PageResult<Item> {
    const items = this.items.slice(query.offset, query.offset + query.limit);
    const hasBuffered = this.items.length > query.offset + items.length;
    const hasMore = hasBuffered ? true : this.end ? false : null;
    return {
      items,
      page: {
        ...query, cachedCount: this.items.length, hasMore,
        stopReason: reason ?? (this.end && !hasBuffered ? "end" : "limit"),
      },
    };
  }
}

export async function fillPage<Item>(
  collection: Collection<Item>,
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
