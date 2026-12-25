import type { AnswerSummary, ListAnswersInput } from "../entity/answer.js";
import type { PageStopReason } from "../entity/pagination.js";
import { Collection } from "../utils/pagination.js";

export type AnswerSort = NonNullable<ListAnswersInput["sort"]>;

export type AnswerBatch = {
  items: AnswerSummary[];
  end: boolean;
  offset?: string;
  nextUrl?: string;
};

export class AnswerList {
  readonly results = new Collection<AnswerSummary>(item => item.answerId);
  readonly offsets = new Set<string>();
  nextUrl?: string;
  stop?: PageStopReason;

  constructor(readonly revision: number) {}

  append({ items, end, offset, nextUrl }: AnswerBatch): number {
    if (offset !== undefined) this.offsets.add(offset);
    this.results.end = end;
    this.nextUrl = nextUrl;
    return this.results.append(items);
  }
}
