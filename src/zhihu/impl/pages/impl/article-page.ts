import type { Response } from "playwright";
import { articleOrigin } from "../../constant/site.js";
import type { ZhihuArticlePage, ZhihuHomePage } from "../page.js";
import { ZhihuError } from "../../../error/index.js";
import { visit } from "../../utils/browser-page.js";
import { initialState } from "../../utils/browser-response.js";
import { id, record, text } from "../../utils/parse.js";
import type { ZhihuTab } from "../../zhihu-tab.js";

export class ArticlePage implements ZhihuArticlePage {
  readonly kind = "article";
  private document?: Response;

  constructor(private readonly tab: ZhihuTab, readonly articleId: string) {}

  async open(timeout: number, from?: ZhihuHomePage): Promise<this> {
    this.document = await this.tab.navigate(this, page => visit(page, `/p/${this.articleId}`, timeout, {
      origin: articleOrigin, waitForDocumentReload: true,
    }), from);
    return this;
  }

  readDetail(timeout: number): Promise<{ title: string; content: string } | undefined> {
    return this.tab.run(this, async () => {
      if (!this.document) throw new ZhihuError("unexpected_response", "The Zhihu article has not been opened");
      const state = await initialState(this.document, timeout);
      const article = record(record(record(state.entities).articles)[this.articleId]);
      const title = text(article.title)?.trim();
      const content = text(article.content)?.trim();
      if (id(article.id) === this.articleId && title && content) return { title, content };
    });
  }
}
