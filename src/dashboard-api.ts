import { type CacheResult, DashboardCache } from "./dashboard-cache";
import { localDate } from "./markdown";
import { AuthError, WeRead, type BookInfo, type BookNotes, type Chapter, type Notebook, type Review, type Transport } from "./weread";

export type ReadingPeriod = "weekly" | "monthly" | "annually" | "overall";
export type SearchScope = 10 | 16;
type Key = string | number;

export interface LibraryBook extends BookInfo {
  bookId: Key;
  category?: string;
  cover?: string;
  intro?: string;
  translator?: string;
  publisher?: string;
  publishTime?: string | number;
  isbn?: string;
  newRating?: number;
  newRatingCount?: number;
  newRatingDetail?: { title?: string; good?: number; fair?: number; poor?: number };
  readingCount?: number;
  soldout?: number;
  reason?: string;
  readUpdateTime?: number;
  finishReading?: number;
  isTop?: number;
  secret?: number;
}

export interface Album {
  albumId: Key;
  name?: string;
  authorName?: string;
  cover?: string;
  trackCount?: number;
  finishStatus?: string;
  intro?: string;
  readerLink?: string;
  deepLink?: string;
}

interface ShelfAlbum {
  albumInfo: Album;
  albumInfoExtra?: { secret?: number; lectureReadUpdateTime?: number; isTop?: number };
}

export interface Shelf {
  books: LibraryBook[];
  albums: ShelfAlbum[];
  archive: { name: string; bookIds?: Key[]; albumIds?: Key[] }[];
  mp?: { book?: BookInfo };
}

export function shelfCount(shelf: Shelf): number {
  return shelf.books.length + shelf.albums.length + Number(Boolean(shelf.mp && Object.keys(shelf.mp).length));
}

export interface Progress {
  progress?: number;
  updateTime?: number;
  recordReadingTime?: number;
  finishTime?: number;
  chapterUid?: Key;
}

export interface CatalogChapter extends Chapter {
  level?: number;
  wordCount?: number;
  price?: number;
  paid?: number;
}

export interface ReadingStats {
  baseTime?: number;
  totalReadTime?: number;
  dayAverageReadTime?: number;
  readDays?: number;
  compare?: number;
  readTimes?: Record<string, number>;
  readStat?: { stat: string; counts: string; scheme?: string }[];
  readLongest?: { book?: LibraryBook; albumInfo?: Album; readTime: number; tags?: string[] }[];
  preferCategory?: { categoryTitle: string; readingTime: number; readingCount: number }[];
  preferCategoryWord?: string;
  preferTime?: number[];
  preferTimeWord?: string;
  preferAuthor?: { name?: string; count?: number; readTime?: string }[];
  preferPublisher?: { name?: string; count?: number }[];
  preferCp?: { count?: number; copyrightInfo?: { name?: string } }[];
  preferBooks?: { bookInfo?: LibraryBook; reason?: string; title?: string }[];
  medals?: { name?: string; title?: string; styleTitle?: string; styleDesc?: string; displayText?: string }[];
  rank?: { text?: string; scheme?: string };
  wrReadTime?: number;
  wrListenTime?: number;
  readRate?: number;
  recordReadingTime?: number;
}

export interface PublicReview extends Review {
  author?: { name?: string };
  htmlContent?: string;
}

export interface PopularHighlight {
  chapterUid?: Key;
  range?: string;
  markText?: string;
  totalCount?: number;
}

export type PopularHighlights = { items?: PopularHighlight[]; chapters?: Chapter[]; totalCount?: number };
export type ChapterHeat = { underlines?: { range?: string; count?: number }[] };
export type ReviewSource = { text: string; link?: string };

export interface Page<T, C> {
  items: T[];
  next?: C;
}

export type ReviewCursor = { maxIdx: number; synckey?: number };
export type SimilarCursor = { maxIdx: number; sessionId?: string };
type BookResult = { bookInfo?: LibraryBook; readingCount?: number; searchIdx?: number };
const uncachedRequests = new Set(["/shelf/sync", "/user/notebooks", "/book/bookmarklist", "/review/list/mine", "/store/search"]);

export class DashboardApi extends WeRead {
  private readonly scope: Promise<string | undefined>;
  private readonly refreshed = new Set<string>();

  constructor(
    apiKey: string, transport: Transport, private readonly viewSignal: AbortSignal,
    private readonly cache: DashboardCache, private readonly forceRefresh: boolean,
    private readonly onResult: (result: CacheResult) => void,
  ) {
    super(apiKey, transport, viewSignal);
    this.scope = cache.forAccount(apiKey);
  }

  private cached<T>(key: unknown[], request: () => Promise<T>): Promise<T> {
    const id = JSON.stringify(key);
    const force = this.forceRefresh && !this.refreshed.has(id);
    this.refreshed.add(id);
    return this.cache.read(this.scope, key, force, this.viewSignal, request, this.onResult, (error) => !(error instanceof AuthError));
  }

  protected override call<T extends object>(api: string, params: Record<string, unknown> = {}): Promise<T> {
    const request = () => super.call<T>(api, params);
    if (uncachedRequests.has(api)) return request();
    const day = api === "/readdata/detail" && params.baseTime === 0 && params.mode !== "overall" ?
      localDate(Date.now() / 1000) : undefined;
    return this.cached([api, params, day], request);
  }

  shelf(): Promise<Shelf> {
    return this.cached(["shelf"], async () => {
      const data = await this.call<Partial<Shelf>>("/shelf/sync");
      if (!Array.isArray(data.books)) throw new Error("书架响应缺少书籍列表");
      return { books: data.books, albums: data.albums ?? [], archive: data.archive ?? [], mp: data.mp };
    });
  }

  notebookSummary() {
    return this.cached(["notebook-summary"], () =>
      this.call<{ totalBookCount: number; totalNoteCount: number }>("/user/notebooks", { count: 1 }));
  }

  override notebooks(): Promise<{ books: Notebook[]; standalone: number }> {
    return this.cached(["notebooks"], () => super.notebooks());
  }

  override bookNotes(notebook: Pick<Notebook, "bookId" | "book"> & Partial<Pick<Notebook, "sort">>): Promise<BookNotes> {
    return this.cached(["book-notes", String(notebook.bookId), notebook.sort], () => super.bookNotes(notebook));
  }

  reading(period: ReadingPeriod, baseTime = 0): Promise<ReadingStats> {
    return this.call("/readdata/detail", { mode: period, baseTime });
  }

  info(bookId: Key): Promise<LibraryBook> {
    return this.call("/book/info", { bookId: String(bookId) });
  }

  async catalog(bookId: Key): Promise<CatalogChapter[]> {
    const data = await this.call<{ chapters?: CatalogChapter[] }>("/book/chapterinfo", { bookId: String(bookId) });
    return data.chapters ?? [];
  }

  async progress(bookId: Key): Promise<Progress | undefined> {
    return (await this.call<{ book?: Progress }>("/book/getprogress", { bookId: String(bookId) })).book;
  }

  async search(keyword: string, scope: SearchScope, maxIdx = 0): Promise<Page<LibraryBook, number>> {
    const label = scope === 16 ? "网文小说" : "电子书";
    const result = await this.call<{ hasMore?: number; results?: { books?: BookResult[] }[] }>(
      "/store/search", { keyword, scope, context: `搜索${label} ${keyword}`, maxIdx },
    );
    const rows = result.results?.flatMap((group) => group.books ?? []) ?? [];
    const items = rows.flatMap(({ bookInfo, readingCount }) =>
      bookInfo?.bookId != null ? [{ ...bookInfo, readingCount }] : [],
    );
    const cursor = rows.at(-1)?.searchIdx;
    return { items, next: result.hasMore && cursor !== undefined && cursor > maxIdx ? cursor : undefined };
  }

  async recommended(): Promise<LibraryBook[]> {
    const data = await this.call<{ books?: LibraryBook[] }>("/book/recommend", {
      count: 12, maxIdx: 0, context: "为我推荐好书",
    });
    return data.books ?? [];
  }

  async similar(book: LibraryBook, cursor: SimilarCursor = { maxIdx: 0 }): Promise<Page<LibraryBook, SimilarCursor>> {
    type Similar = { booksimilar?: { sessionId?: string; books?: { idx?: number; book?: BookResult }[] } };
    const { booksimilar } = await this.call<Similar>("/book/similar", {
      bookId: String(book.bookId), context: "查看这本书的相似推荐", count: 12, ...cursor,
    });
    const rows = booksimilar?.books ?? [];
    const last = rows.at(-1)?.idx;
    const items = rows.flatMap((row) => row.book?.bookInfo ? [row.book.bookInfo] : []);
    return {
      items,
      next: rows.length >= 12 && last !== undefined && last > cursor.maxIdx
        ? { maxIdx: last, sessionId: booksimilar?.sessionId ?? cursor.sessionId }
        : undefined,
    };
  }

  popular(bookId: Key, chapterUid?: Key): Promise<PopularHighlights> {
    return this.call("/book/bestbookmarks", {
      bookId: String(bookId),
      ...(chapterUid == null ? {} : { chapterUid: Number(chapterUid) }),
    });
  }

  chapterHeat(bookId: Key, chapterUid: Key): Promise<ChapterHeat> {
    return this.call("/book/underlines", { bookId: String(bookId), chapterUid: Number(chapterUid) });
  }

  async highlightThoughts(
    bookId: Key, chapterUid: Key, range: string, cursor: ReviewCursor = { maxIdx: 0 },
  ): Promise<Page<PublicReview, ReviewCursor>> {
    type Group = { hasMore?: number; maxIdx?: number; synckey?: number; pageReviews?: { review?: PublicReview }[] };
    const { reviews } = await this.call<{ reviews?: Group[] }>("/book/readreviews", {
      bookId: String(bookId), chapterUid: Number(chapterUid), reviews: [{ range, count: 20, ...cursor }],
    });
    const page = reviews?.[0];
    return {
      items: page?.pageReviews?.flatMap((row) => row.review ? [row.review] : []) ?? [],
      next: page?.hasMore && page.maxIdx !== undefined && page.maxIdx > cursor.maxIdx
        ? { maxIdx: page.maxIdx, synckey: page.synckey }
        : undefined,
    };
  }

  async publicReviews(bookId: Key, filter: number, cursor: ReviewCursor = { maxIdx: 0 }):
    Promise<Page<PublicReview, ReviewCursor> & { reviewsCnt?: number; expert?: string }> {
    type Reply = {
      reviews?: { idx?: number; review?: { review?: PublicReview } }[];
      reviewsHasMore?: number;
      synckey?: number;
      reviewsCnt?: number;
      deepVRecommendInfo?: { title?: string; subtitle?: string };
    };
    const result = await this.call<Reply>("/review/list", {
      bookId: String(bookId), reviewListType: filter, count: 12, ...cursor,
    });
    const last = result.reviews?.at(-1)?.idx;
    return {
      items: result.reviews?.flatMap((row) => row.review?.review ? [row.review.review] : []) ?? [],
      next: result.reviewsHasMore && last !== undefined && last > cursor.maxIdx
        ? { maxIdx: last, synckey: result.synckey }
        : undefined,
      reviewsCnt: result.reviewsCnt,
      expert: [result.deepVRecommendInfo?.title, result.deepVRecommendInfo?.subtitle].filter(Boolean).join(" · "),
    };
  }
}
