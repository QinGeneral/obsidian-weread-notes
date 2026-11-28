export const GATEWAY = "https://i.weread.qq.com/api/agent/gateway";
export const SKILL_VERSION = "1.0.6";

type Id = string | number;
type Cursor = string | number;
type GatewayReply = { errcode?: number | string; upgrade_info?: unknown };
export type Transport = (key: string, body: string, signal: AbortSignal) =>
  Promise<{ status: number; text: string; retryAfter?: string }>;

export interface BookInfo {
  title?: string;
  author?: string;
  readerLink?: string;
  deepLink?: string;
}

export function safeLink(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (["https:", "weread:"].includes(url.protocol) && !url.username && !url.password) return value;
  } catch {
    // Some records omit a usable link.
  }
}

export function bookLink(book: BookInfo): { url: string; label: string } | undefined {
  const reader = safeLink(book.readerLink);
  if (reader) return { url: reader, label: "打开阅读" };
  const details = safeLink(book.deepLink);
  if (details) return { url: details, label: "查看详情" };
}

export interface Notebook {
  bookId: Id;
  book?: BookInfo;
  sort: Cursor;
  noteCount: number;
  reviewCount: number;
  bookmarkCount: number;
}

export interface Highlight {
  bookmarkId: Id;
  chapterUid?: Id;
  chapterIdx?: number;
  markText?: string;
  range?: string;
  createTime?: number;
  type?: number;
}

export interface Review {
  reviewId: Id;
  chapterUid?: Id;
  chapterIdx?: number;
  chapterName?: string;
  content?: string;
  abstract?: string;
  range?: string;
  createTime?: number;
  star?: number;
}

export interface Chapter {
  chapterUid: Id;
  chapterIdx?: number;
  title?: string;
}

export interface BookNotes {
  book: BookInfo;
  highlights: Highlight[];
  reviews: Review[];
  chapters: Chapter[];
}

export class AuthError extends Error {}

function list<T>(value: T[] | undefined, label: string): T[] {
  if (!Array.isArray(value)) throw new Error(`网关缺少${label}列表`);
  return value;
}

function count(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`网关的${label}数量无效`);
  return value;
}

function more(value: number | boolean | string): boolean {
  if (value === 1 || value === true || value === "1") return true;
  if (value === 0 || value === false || value === "0") return false;
  throw new Error("网关未返回有效的分页状态");
}

function nextCursor(value: Cursor | undefined, seen: Set<string>, hasEntries: boolean): Cursor {
  if (!hasEntries || (typeof value !== "string" && typeof value !== "number") || value === "" ||
      (typeof value === "number" && !Number.isFinite(value)) || seen.has(String(value))) {
    throw new Error("网关分页游标无效或重复");
  }
  seen.add(String(value));
  return value;
}

function id(value: Id | undefined): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  throw new Error("网关返回了无效的笔记或书籍 ID");
}

function checkCount(actual: number, expected: number, label: string): void {
  if (actual !== expected) throw new Error(`${label}预期 ${expected} 条，网关返回 ${actual} 条`);
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const abort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Request aborted", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export class WeRead {
  private nextRequest = 0;
  upgradeAvailable = false;

  constructor(
    private readonly key: string,
    private readonly transport: Transport,
    private readonly signal: AbortSignal,
  ) {}

  protected async call<T extends object>(api: string, params: Record<string, unknown> = {}): Promise<T> {
    const body = JSON.stringify({ api_name: api, skill_version: SKILL_VERSION, ...params });
    for (let attempt = 0; ; attempt++) {
      const startAt = Math.max(Date.now(), this.nextRequest);
      this.nextRequest = startAt + 200;
      await delay(startAt - Date.now(), this.signal);

      let response;
      try {
        response = await this.transport(this.key, body, this.signal);
      } catch {
        this.signal.throwIfAborted();
        if (attempt >= 2) throw new Error(`${api} 无法连接微信读书`);
        await delay(1000 * 2 ** attempt, this.signal);
        continue;
      }
      this.signal.throwIfAborted();
      const { status, text, retryAfter } = response;
      if (status === 401 || status === 403) throw new AuthError("微信读书拒绝了此 API Key，请在插件设置中检查密钥");
      if ((status === 429 || status >= 500) && attempt < 2) {
        const retryMs = retryAfter ? Number(retryAfter) * 1000 : 0;
        await delay(Math.min(30_000, Math.max(1000 * 2 ** attempt, retryMs || 0)), this.signal);
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`${api} 请求失败（HTTP ${status}）`);

      let data: unknown;
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        throw new Error(`${api} 返回了无效的 JSON`);
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error(`${api} 返回了无效的响应`);
      }
      const reply = data as T & GatewayReply;
      if (reply.upgrade_info) this.upgradeAvailable = true;
      if (reply.errcode != null && Number(reply.errcode) !== 0) {
        const code = Number(reply.errcode);
        if (code === -2013) {
          throw new AuthError("微信读书认证失败，请在插件设置中检查 API Key");
        }
        throw new Error(`${api} 网关错误（${Number.isFinite(code) ? code : "未知"}）`);
      }
      return reply;
    }
  }

  async notebooks(): Promise<{ books: Notebook[]; standalone: number }> {
    interface Page {
      books: Notebook[];
      hasMore: number;
      totalBookCount: number;
      totalNoteCount: number;
      noBookReviewCount?: number;
    }
    const books = new Map<string, Notebook>();
    const cursors = new Set<string>();
    const totals = new Set<number>();
    let cursor: Cursor | undefined;
    let first: Page | undefined;
    for (let pageNo = 0; pageNo < 10000; pageNo++) {
      const params: Record<string, Id> = { count: 100 };
      if (cursor !== undefined) params.lastSort = cursor;
      const page = await this.call<Page>("/user/notebooks", params);
      first ??= page;
      totals.add(count(page.totalBookCount, "书籍"));
      const entries = list(page.books, "笔记本");
      for (const entry of entries) {
        count(entry.noteCount, "划线");
        count(entry.reviewCount, "个人想法／点评");
        count(entry.bookmarkCount, "书签");
        books.set(id(entry.bookId), entry);
      }
      if (!more(page.hasMore)) {
        for (const expected of totals) checkCount(books.size, expected, "笔记书籍");
        const standalone = count(first.noBookReviewCount ?? 0, "非书籍想法");
        const total = [...books.values()].reduce(
          (sum, book) => sum + book.noteCount + book.reviewCount + book.bookmarkCount, standalone,
        );
        checkCount(total, count(first.totalNoteCount, "笔记"), "账户笔记统计");
        return { books: [...books.values()], standalone };
      }
      cursor = nextCursor(entries.at(-1)?.sort, cursors, entries.length > 0);
    }
    throw new Error("笔记本分页超过上限");
  }

  private async reviews(bookId: string): Promise<Review[]> {
    interface ReviewPage {
      reviews: { review?: Review; reviewId?: Id }[];
      synckey: Cursor;
      totalCount: number;
      hasMore: number;
    }
    const reviews = new Map<string, Review>();
    const cursors = new Set(["0"]);
    const totals = new Set<number>();
    let cursor: Cursor = 0;
    for (let pageNo = 0; pageNo < 10000; pageNo++) {
      const page = await this.call<ReviewPage>("/review/list/mine", { bookid: bookId, count: 100, synckey: cursor });
      totals.add(count(page.totalCount, "个人想法／点评"));
      const entries = list(page.reviews, "个人想法／点评");
      for (const entry of entries) {
        if (!entry.review) throw new Error("网关缺少个人想法／点评明细");
        const reviewId = id(entry.review.reviewId ?? entry.reviewId);
        reviews.set(reviewId, { ...entry.review, reviewId });
      }
      if (!more(page.hasMore)) {
        for (const expected of totals) checkCount(reviews.size, expected, "个人想法／点评");
        return [...reviews.values()];
      }
      cursor = nextCursor(page.synckey, cursors, entries.length > 0);
    }
    throw new Error("个人想法／点评分页超过上限");
  }

  async bookNotes(notebook: Pick<Notebook, "bookId" | "book">): Promise<BookNotes> {
    interface Bookmarks {
      updated: Highlight[];
      chapters?: Chapter[];
      book?: BookInfo;
    }
    const bookId = id(notebook.bookId);
    const bookmarks = await this.call<Bookmarks>("/book/bookmarklist", { bookId });
    const reviews = await this.reviews(bookId);
    const highlights = new Map<string, Highlight>();
    for (const item of list(bookmarks.updated, "划线")) {
      if (item.type !== 0) highlights.set(id(item.bookmarkId), item);
    }
    return {
      book: { ...bookmarks.book, ...notebook.book },
      highlights: [...highlights.values()],
      reviews,
      chapters: bookmarks.chapters ?? [],
    };
  }
}
