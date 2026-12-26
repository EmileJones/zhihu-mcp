import type { Response } from "playwright";
import { articleOrigin } from "../constant/site.js";
import { visit } from "../utils/browser-page.js";
import { ZhihuError } from "../error/index.js";
import { id, record, text } from "../utils/parse.js";
import { initialState } from "../utils/browser-response.js";
import type { WorkPage } from "../work-page.js";

export class ArticlePage {
  private document?: Response;

  constructor(private readonly work: WorkPage, readonly articleId: string) {}

  async open(timeout: number): Promise<this> {
    await this.work.transition(this, async () => {
      this.document = await visit(this.work.page, `/p/${this.articleId}`, timeout, {
        origin: articleOrigin, waitForDocumentReload: true,
      });
    });
    return this;
  }

  async readDetail(timeout: number): Promise<{ title: string; content: string } | undefined> {
    this.work.assertCurrent(this);
    if (!this.document) throw new ZhihuError("unexpected_response", "The Zhihu article has not been opened");
    const state = await initialState(this.document, timeout);
    const article = record(record(record(state.entities).articles)[this.articleId]);
    const title = text(article.title)?.trim();
    const content = text(article.content)?.trim();
    if (id(article.id) === this.articleId && title && content) return { title, content };
  }
}
