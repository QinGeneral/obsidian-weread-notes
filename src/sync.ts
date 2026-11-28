import { AuthError, type Notebook, type WeRead } from "./weread";
import {
  bookFileName, bookMarkdown, bookOwner, INDEX_NAME, INDEX_OWNER, indexMarkdown,
  type IndexEntry, type IndexReport,
} from "./markdown";

export type WriteResult = "created" | "updated" | "unchanged";

export interface SyncStore {
  findBook(bookId: string): string | undefined;
  write(name: string, owner: string, markdown: string, createOnly?: boolean): Promise<WriteResult>;
}

export interface SyncResult extends IndexReport {
  written: Record<WriteResult, number>;
}

function title(book: Notebook): string {
  return book.book?.title || String(book.bookId);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function syncNotes(
  api: WeRead,
  openStore: () => Promise<SyncStore>,
  progress: (done: number, total: number, saved: number) => void,
  signal: AbortSignal,
): Promise<SyncResult> {
  const { books, standalone } = await api.notebooks();
  signal.throwIfAborted();
  const store = await openStore();
  const entries: IndexEntry[] = books.map((book) => ({
    title: title(book), highlights: 0, reviews: 0, bookmarks: book.bookmarkCount,
  }));
  const report: SyncResult = {
    entries, standalone, upgradeAvailable: false,
    expectedHighlights: books.reduce((sum, book) => sum + book.noteCount, 0),
    expectedReviews: books.reduce((sum, book) => sum + book.reviewCount, 0),
    written: { created: 0, updated: 0, unchanged: 0 },
  };
  let cursor = 0;
  let done = 0;
  let saved = 0;
  progress(0, books.length, 0);

  async function syncBooks(): Promise<void> {
    while (!signal.aborted && !report.stopped && cursor < books.length) {
      const index = cursor++;
      const book = books[index];
      const entry = entries[index];
      try {
        const notes = await api.bookNotes(book);
        if (signal.aborted || report.stopped) return;

        const discrepancy: string[] = [];
        if (notes.highlights.length !== book.noteCount) {
          discrepancy.push(`划线返回 ${notes.highlights.length} 条，概览为 ${book.noteCount} 条`);
        }
        if (notes.reviews.length !== book.reviewCount) {
          discrepancy.push(`想法／点评返回 ${notes.reviews.length} 条，概览为 ${book.reviewCount} 条`);
        }
        const bookId = String(book.bookId);
        const current = store.findBook(bookId);
        const name = current ?? bookFileName(notes.book.title || entry.title, bookId);
        const fewer = notes.highlights.length < book.noteCount || notes.reviews.length < book.reviewCount;
        const warning = discrepancy.join("；");
        if (fewer && current) throw new Error(`${warning}。已保留上次的文件`);

        const result = await store.write(name, bookOwner(bookId), bookMarkdown(book, notes, warning), fewer);
        report.written[result]++;
        entry.fileName = name;
        entry.highlights = notes.highlights.length;
        entry.reviews = notes.reviews.length;
        entry.issue = warning || undefined;
        saved++;
      } catch (error) {
        if (signal.aborted) return;
        entry.issue = errorMessage(error);
        if (error instanceof AuthError) report.stopped = entry.issue;
      }
      progress(++done, books.length, saved);
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, books.length) }, syncBooks));
  if (signal.aborted) throwIfUnloaded(signal);
  if (signal.aborted) report.stopped = "用户取消";
  for (const entry of entries) {
    if (report.stopped && !entry.fileName && !entry.issue) entry.issue = "未完成";
  }
  report.upgradeAvailable = api.upgradeAvailable;
  await store.write(INDEX_NAME, INDEX_OWNER, indexMarkdown(report));
  return report;
}

export const PLUGIN_UNLOADED = "plugin-unloaded";

function throwIfUnloaded(signal: AbortSignal): void {
  if (signal.reason === PLUGIN_UNLOADED) signal.throwIfAborted();
}
