import { Component, ItemView, MarkdownRenderer, type WorkspaceLeaf } from "obsidian";
import type { CacheResult } from "./dashboard-cache";
import {
  DashboardApi, shelfCount, type Album, type LibraryBook, type Page, type ReadingPeriod, type ReadingStats,
  type ReviewCursor, type SearchScope, type Shelf, type SimilarCursor,
} from "./dashboard-api";
import {
  albumDescription, bookName, bookRow, breakdown, button, cover, duration, expandable, externalLink, filterInput,
  icon, iconButton, item, metric, number, plainText, progress, reviewCard, section, select, status, timeChart,
} from "./dashboard-ui";
import { localDate, noteBlockLines, noteBlocks } from "./markdown";
import { bookLink, type Notebook } from "./weread";

export const DASHBOARD_VIEW = "weread-notes-dashboard";

const tabs = [
  ["overview", "概览"], ["reading", "阅读统计"], ["shelf", "书架"], ["notes", "笔记"], ["discover", "发现"],
] as const;
const tabIcons = { overview: "layout-dashboard", reading: "chart-no-axes-column", shelf: "library-big", notes: "notebook-pen", discover: "compass" };
const bookTabs = [
  ["info", "资料与目录"], ["notes", "我的笔记"], ["highlights", "热门划线"],
  ["reviews", "公开点评"], ["similar", "相似书籍"],
] as const;
const periods = [["weekly", "自然周"], ["monthly", "自然月"], ["annually", "自然年"], ["overall", "全部历史"]] as const;
const shelfKinds = [["all", "全部条目"], ["book", "电子书"], ["album", "有声书"], ["article", "文章收藏"]] as const;
const shelfOrders = [["recent", "最近阅读"], ["title", "按书名"]] as const;
const searchScopes = [["10", "电子书"], ["16", "网文小说"]] as const;
const reviewFilters = [["0", "全部"], ["3", "最新"], ["1", "推荐"], ["4", "一般"], ["2", "差评"]] as const;
const pageSizes = [["30", "每页 30 条"], ["60", "每页 60 条"], ["100", "每页 100 条"]] as const;
const cacheDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
type Tab = typeof tabs[number][0];
type BookTab = typeof bookTabs[number][0];
type Paging = { page: number; size: typeof pageSizes[number][0] };
type SearchResults = { query: string; scope: SearchScope; page?: Page<LibraryBook, number> };
type BookView = { book: LibraryBook; tab: BookTab; paging: Paging; scrollTop: number };
type ShelfKind = typeof shelfKinds[number][0];
type ShelfItem = {
  id: string;
  kind: Exclude<ShelfKind, "all">;
  book?: LibraryBook;
  album?: Album;
  name: string;
  details: string[];
  source?: string;
  date?: number;
  pinned?: number;
  private?: number;
};

interface DashboardActions {
  pluginName: string;
  connect(signal: AbortSignal, forceRefresh: boolean, onResult: (result: CacheResult) => void): DashboardApi | undefined;
  openIndex(): Promise<void>;
  openBookNote(id: string): Promise<void>;
  sync(): Promise<void>;
}

function archiveItems(shelf: Shelf): ShelfItem[] {
  const books = shelf.books.map((book): ShelfItem => ({
    kind: "book", book, id: String(book.bookId), name: bookName(book), date: book.readUpdateTime, pinned: book.isTop,
    private: book.secret,
    details: [
      book.author ?? "", book.category ?? "",
      book.isTop === 1 ? "置顶" : "", book.finishReading === 1 ? "已读完" : "",
      book.secret === 1 ? "私密" : "", localDate(book.readUpdateTime),
    ],
    source: book.cover,
  }));
  const albums = shelf.albums.map(({ albumInfo: album, albumInfoExtra: extra }): ShelfItem => ({
    kind: "album", album, id: String(album.albumId), name: album.name || String(album.albumId), pinned: extra?.isTop,
    date: extra?.lectureReadUpdateTime, private: extra?.secret,
    details: [...albumDescription(album), extra?.secret === 1 ? "私密" : "", localDate(extra?.lectureReadUpdateTime)],
    source: album.cover,
  }));
  const items = [...books, ...albums].sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || (b.date ?? 0) - (a.date ?? 0));
  if (shelfCount(shelf) > items.length) {
    items.push({ kind: "article", id: "articles", name: "文章收藏", private: 1, details: ["私密", "微信读书文章收藏入口"] });
  }
  return items;
}

export class WeReadDashboard extends ItemView {
  private controller?: AbortController;
  private preview?: Component;
  private chrome!: { body: HTMLElement; freshness: HTMLElement; refresh: HTMLButtonElement };
  private readonly navButtons = new Map<Tab, HTMLButtonElement>();
  private readonly tabScroll = new Map<Tab, number>();
  private lastPage?: { tab: Tab; book?: BookView };
  private pendingScroll?: number;
  private restoreBookId?: string;
  private pendingLoads = 0;
  private tab: Tab = "overview";
  private bookView?: BookView;
  private bookHistory: BookView[] = [];
  private shelfQuery = "";
  private shelfKind: ShelfKind = "all";
  private shelfOrder: typeof shelfOrders[number][0] = "recent";
  private readonly shelfPaging: Paging = { page: 0, size: "30" };
  private archive = "";
  private noteQuery = "";
  private noteOrder = "recent";
  private readonly notePaging: Paging = { page: 0, size: "30" };
  private period: ReadingPeriod = "monthly";
  private date = "";
  private query = "";
  private searchScope: typeof searchScopes[number][0] = "10";
  private searchResults?: SearchResults;

  constructor(leaf: WorkspaceLeaf, private readonly actions: DashboardActions) {
    super(leaf);
  }

  getViewType(): string { return DASHBOARD_VIEW; }
  getDisplayText(): string { return "微信读书"; }
  getIcon(): string { return "library-big"; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("weread-dashboard");
    this.contentEl.empty();
    const frame = this.contentEl.createDiv("weread-dashboard-frame");
    const bar = frame.createDiv("weread-chrome");
    const header = bar.createDiv("weread-dashboard-header");
    const brand = header.createDiv("weread-brand");
    icon(brand, "book-open");
    brand.createEl("h1", { text: "微信读书" });
    const actions = header.createDiv("weread-dashboard-actions");
    const freshness = actions.createSpan({ cls: "weread-cache-status", attr: { role: "status" } });
    const refresh = iconButton(actions, "refresh-cw", "刷新数据", () => this.render(true));
    const nav = bar.createEl("nav", { cls: "weread-nav weread-main-nav", attr: { "aria-label": "微信读书面板" } });
    this.navButtons.clear();
    for (const [tab, title] of tabs) {
      const control = button(nav, "", () => this.navigateTab(tab));
      icon(control, tabIcons[tab]);
      control.createSpan({ text: title });
      this.navButtons.set(tab, control);
    }
    nav.addEventListener("keydown", (event) => {
      const buttons = [...this.navButtons.values()];
      const from = buttons.indexOf(event.target as HTMLButtonElement);
      if (from === -1) return;
      const offset = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
        offset ? (from + offset + buttons.length) % buttons.length : -1;
      if (index < 0) return;
      event.preventDefault();
      buttons[index].focus();
    });
    this.chrome = { body: frame.createDiv("weread-dashboard-body"), freshness, refresh };
    this.registerDomEvent(this.contentEl, "wheel", () => { this.pendingScroll = undefined; }, { passive: true });
    this.render();
  }

  async onClose(): Promise<void> {
    this.controller?.abort();
    this.releasePreview();
    this.contentEl.empty();
  }

  private releasePreview(): void {
    if (this.preview) this.removeChild(this.preview);
    this.preview = undefined;
  }

  private render(forceRefresh = false): void {
    if (forceRefresh && this.tab === "discover" && !this.bookView) this.searchResults = undefined;
    const scrollTop = this.pendingScroll ?? this.contentEl.scrollTop;
    if (this.lastPage?.book) this.lastPage.book.scrollTop = scrollTop;
    else if (this.lastPage) this.tabScroll.set(this.lastPage.tab, scrollTop);
    this.lastPage = { tab: this.tab, book: this.bookView };
    this.pendingScroll = this.bookView ? this.bookView.scrollTop : (this.tabScroll.get(this.tab) ?? 0);
    this.controller?.abort();
    this.releasePreview();
    this.controller = new AbortController();
    const { body, freshness, refresh } = this.chrome;
    body.empty();
    body.toggleClass("weread-overview", !this.bookView && this.tab === "overview");
    freshness.setText("");
    freshness.removeAttribute("data-source");
    this.pendingLoads = 0;
    refresh.disabled = forceRefresh;
    refresh.toggleClass("is-refreshing", forceRefresh);
    this.contentEl.scrollTop = 0;
    for (const [tab, control] of this.navButtons) control.setAttribute("aria-pressed", String(tab === this.tab));
    const signal = this.controller.signal;
    const sources = new Map<CacheResult["source"], number>();
    const api = this.actions.connect(signal, forceRefresh, ({ source, savedAt }) => {
      if (signal.aborted) return;
      sources.set(source, Math.min(savedAt, sources.get(source) ?? savedAt));
      const stale = sources.get("stale");
      const cached = sources.get("cache");
      const timestamp = stale ?? cached;
      freshness.dataset.source = stale ? "stale" : cached ? "cache" : "live";
      freshness.title = timestamp ? `缓存更新于 ${cacheDate.format(timestamp)}` : "已从微信读书更新";
      freshness.setText(stale ? "离线缓存" : cached ? "本地缓存" : "已更新");
    });
    if (!api) {
      status(body, `请在「${this.actions.pluginName}」插件设置中添加 API Key，再刷新面板。`);
    } else if (this.bookView) {
      this.renderBook(body, api, this.bookView);
    } else {
      switch (this.tab) {
        case "overview": this.renderOverview(body, api); break;
        case "reading": this.renderReading(body, api); break;
        case "shelf": this.renderShelf(body, api); break;
        case "notes": this.renderNotes(body, api); break;
        case "discover": this.renderDiscover(body, api); break;
      }
    }
    if (!this.pendingLoads) this.finishRefresh();
    this.restoreViewport();
  }

  private navigateTab(tab: Tab): void {
    if (this.tab === tab && !this.bookView) return;
    this.tab = tab;
    this.bookView = undefined;
    this.bookHistory = [];
    this.restoreBookId = undefined;
    this.render();
  }

  private finishRefresh(): void {
    this.chrome.refresh.disabled = false;
    this.chrome.refresh.removeClass("is-refreshing");
  }

  private restoreViewport(): void {
    if (this.pendingScroll !== undefined) {
      this.contentEl.scrollTop = this.pendingScroll;
      if (Math.abs(this.contentEl.scrollTop - this.pendingScroll) < 2 || !this.pendingLoads) this.pendingScroll = undefined;
    }
    if (this.restoreBookId !== undefined) {
      const visible = this.chrome.body.querySelector<HTMLButtonElement>(`[data-weread-book-id="${CSS.escape(this.restoreBookId)}"]`);
      if (visible) visible.focus({ preventScroll: true });
      if (visible || !this.pendingLoads) this.restoreBookId = undefined;
    }
  }

  private renderTabs<T extends string>(
    parent: HTMLElement, label: string, names: readonly (readonly [T, string])[],
    active: T, navigate: (id: T) => void,
  ): void {
    const nav = parent.createEl("nav", { cls: "weread-nav", attr: { "aria-label": label } });
    for (const [id, title] of names) {
      button(nav, title, () => navigate(id)).setAttribute("aria-pressed", String(id === active));
    }
  }

  private async loadSection<T>(parent: HTMLElement, label: string, request: () => Promise<T>, render: (data: T) => void): Promise<void> {
    const signal = this.controller?.signal;
    this.pendingLoads++;
    parent.empty();
    status(parent, `正在加载${label}…`).addClass("is-loading");
    parent.setAttribute("aria-busy", "true");
    try {
      const data = await request();
      if (signal?.aborted || !this.contentEl.contains(parent)) return;
      parent.empty();
      render(data);
    } catch (error) {
      if (signal?.aborted || !this.contentEl.contains(parent)) return;
      parent.empty();
      status(parent, `${label}加载失败 · ${error instanceof Error ? error.message : "请重试"}`).addClass("is-error");
      button(parent, "重试", () => void this.loadSection(parent, label, request, render));
    } finally {
      if (signal === this.controller?.signal && !signal?.aborted) {
        parent.removeAttribute("aria-busy");
        this.pendingLoads--;
        if (!this.pendingLoads) this.finishRefresh();
        this.restoreViewport();
      }
    }
  }

  private openBook(book: LibraryBook, tab: BookTab = "info"): void {
    if (this.bookView) this.bookHistory.push(this.bookView);
    this.bookView = { book, tab, paging: { page: 0, size: "30" }, scrollTop: 0 };
    this.render();
    this.chrome.body.querySelector<HTMLElement>(".weread-book-title")?.focus({ preventScroll: true });
  }

  private renderOverview(parent: HTMLElement, api: DashboardApi): void {
    const cards = parent.createDiv("weread-metrics");
    const shelfCard = cards.createDiv();
    const noteCard = cards.createDiv();
    const readingCard = cards.createDiv();
    const recent = section(parent, "最近阅读");
    recent.hidden = true;
    void this.loadSection(shelfCard, "书架", () => api.shelf(), (shelf) => {
      metric(shelfCard, "书架条目", number(shelfCount(shelf)),
        `电子书 ${number(shelf.books.length)} · 有声书 ${number(shelf.albums.length)}`, "library-big");
      const books = shelf.books.filter((book) => (book.readUpdateTime ?? 0) > 0)
        .sort((a, b) => (b.readUpdateTime ?? 0) - (a.readUpdateTime ?? 0)).slice(0, 5);
      recent.hidden = false;
      if (!books.length) status(recent, "暂无最近阅读记录");
      for (const book of books) {
        const details = item(recent, bookName(book), [book.author ?? ""], book.cover, () => this.openBook(book), String(book.bookId));
        const progressRow = details.createDiv();
        void this.loadSection(progressRow, "阅读进度", () => api.progress(book.bookId), (data) => progress(progressRow, data));
      }
    });
    void this.loadSection(noteCard, "笔记概况", () => api.notebookSummary(), ({ totalNoteCount, totalBookCount }) => {
      metric(noteCard, "笔记总数", number(totalNoteCount), `分布在 ${number(totalBookCount)} 本书`, "notebook-pen");
    });
    void this.loadSection(readingCard, "本月阅读", () => api.reading("monthly"), (stats) => {
      metric(readingCard, "本月阅读与收听", duration(stats.totalReadTime), `阅读 ${number(stats.readDays)} 天`, "clock-3");
    });
  }

  private renderReading(parent: HTMLElement, api: DashboardApi): void {
    const toolbar = parent.createDiv("weread-toolbar");
    const result = parent.createDiv();
    const refresh = () => {
      const timestamp = this.date && this.period !== "overall" ? Date.parse(`${this.date}T00:00:00+08:00`) / 1000 : 0;
      const surface = result.createDiv();
      result.replaceChildren(surface);
      void this.loadSection(surface, "阅读统计", () => api.reading(this.period, timestamp), (stats) => {
        this.renderReadingStats(surface, stats);
      });
    };
    select(toolbar, "统计周期", periods, this.period, (value) => {
      this.period = value;
      dateControl.hidden = value === "overall";
      refresh();
    });
    const dateControl = toolbar.createEl("label", { cls: "weread-date", text: "所在日期" });
    dateControl.hidden = this.period === "overall";
    const date = dateControl.createEl("input", {
      type: "date", value: this.date, attr: { max: localDate(Date.now() / 1000) },
    });
    date.addEventListener("change", () => {
      if (!date.validity.valid) return;
      this.date = date.value;
      refresh();
    });
    button(dateControl, "当前", () => {
      this.date = "";
      date.value = "";
      refresh();
    });
    refresh();
  }

  private renderReadingStats(parent: HTMLElement, stats: ReadingStats): void {
    const cards = parent.createDiv("weread-metrics");
    const compare = stats.compare === undefined ? "" :
      `较上期 ${new Intl.NumberFormat("zh-CN", { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1 }).format(stats.compare)}`;
    const periodLabel = stats.baseTime ? `起始日期 ${localDate(stats.baseTime)}` : undefined;
    metric(cards, "阅读与收听时长", duration(stats.totalReadTime), periodLabel);
    metric(cards, "阅读天数", number(stats.readDays));
    metric(cards, "自然日均", duration(stats.dayAverageReadTime), compare);

    if (stats.readStat?.length || stats.rank || stats.readRate !== undefined || stats.recordReadingTime !== undefined) {
      const summary = section(parent, "阅读记录");
      const list = summary.createDiv("weread-chips");
      for (const record of stats.readStat ?? []) {
        if (record.scheme) externalLink(list, `${record.stat} ${record.counts}`, record.scheme);
        else list.createSpan({ text: `${record.stat} ${record.counts}` });
      }
      if (stats.rank?.text) {
        if (stats.rank.scheme) externalLink(list, stats.rank.text, stats.rank.scheme);
        else list.createSpan({ text: stats.rank.text });
      }
      if (stats.readRate !== undefined) list.createSpan({ text: `文字阅读 ${number(stats.readRate)}%` });
      if (stats.wrReadTime !== undefined) list.createSpan({ text: `阅读 ${duration(stats.wrReadTime)}` });
      if (stats.wrListenTime !== undefined) list.createSpan({ text: `收听 ${duration(stats.wrListenTime)}` });
      if (stats.recordReadingTime !== undefined) list.createSpan({ text: `朗读 ${duration(stats.recordReadingTime)}` });
    }

    const trend = section(parent, "时长分布");
    const bins = Object.entries(stats.readTimes ?? {}).sort(([a], [b]) => Number(a) - Number(b));
    timeChart(trend, bins.map(([stamp, value]) => {
      const day = localDate(Number(stamp));
      return { label: this.period === "overall" ? day.slice(0, 4) :
        this.period === "annually" ? day.slice(0, 7) : day.slice(5), value };
    }));
    if (stats.readLongest?.length) {
      const longest = section(parent, "本周期读得最多");
      for (const entry of stats.readLongest) {
        const extras = [duration(entry.readTime), ...(entry.tags ?? [])];
        if (entry.book) {
          const book = entry.book;
          bookRow(longest, book, extras, () => this.openBook(book));
        } else if (entry.albumInfo) {
          this.albumRow(longest, entry.albumInfo, extras);
        }
      }
    }
    const categories = stats.preferCategory?.filter((entry) => entry.readingTime > 0) ?? [];
    breakdown(parent, stats.preferCategoryWord || "分类偏好", categories.map((entry) => ({
      label: entry.categoryTitle, detail: `${duration(entry.readingTime)} · ${number(entry.readingCount)} 本`,
    })));
    if (stats.preferTime?.some((value) => value > 0)) {
      timeChart(section(parent, stats.preferTimeWord || "阅读时段"), stats.preferTime.map((value, index) => ({
        label: `${(index + 6) % 24}:00`, value,
      })));
    }
    breakdown(parent, "常读作者", (stats.preferAuthor ?? []).map((entry) => ({
      label: entry.name ?? "", detail: [entry.readTime, entry.count === undefined ? "" : `${number(entry.count)} 本`].filter(Boolean).join(" · "),
    })).filter((entry) => entry.label));
    breakdown(parent, "常读出版社", (stats.preferPublisher ?? []).flatMap((entry) =>
      entry.name ? [{ label: entry.name, detail: `${number(entry.count)} 本` }] : [],
    ));
    breakdown(parent, "常读版权方", (stats.preferCp ?? []).flatMap((entry) =>
      entry.copyrightInfo?.name ? [{ label: entry.copyrightInfo.name, detail: `${number(entry.count)} 本` }] : [],
    ));
    const preferences = (stats.preferBooks ?? []).filter((row) => row.bookInfo?.bookId != null);
    if (preferences.length) {
      const list = section(parent, "阅读偏好书籍");
      for (const { bookInfo: book, title, reason } of preferences) {
        if (book) bookRow(list, book, [title ?? "", reason ?? ""], () => this.openBook(book));
      }
    }
    breakdown(parent, "阅读勋章", (stats.medals ?? []).flatMap((entry) => {
      const label = entry.title || entry.styleTitle || entry.name;
      return label ? [{ label, detail: entry.displayText || entry.styleDesc || "" }] : [];
    }));
  }

  private albumRow(parent: HTMLElement, album: Album, extras: string[]): void {
    const children = item(parent, album.name || String(album.albumId), [...albumDescription(album), ...extras], album.cover);
    const link = bookLink(album);
    if (link) externalLink(children, link.label, link.url);
    expandable(children, plainText(album.intro), 100);
  }

  private localPages<T>(
    parent: HTMLElement, rows: T[], paging: Paging, draw: (target: HTMLElement, page: T[]) => void,
  ): void {
    parent.empty();
    if (!rows.length) {
      status(parent, "没有符合当前筛选的条目");
      return;
    }
    const pager = parent.createDiv("weread-toolbar weread-pager");
    const summary = pager.createSpan({ cls: "weread-list-count", attr: { role: "status", tabindex: "-1" } });
    select(pager, "每页条数", pageSizes, paging.size, (value) => {
      paging.size = value;
      paging.page = 0;
      render();
    });
    const navigation = pager.createDiv("weread-pagination-actions");
    const previous = button(navigation, "上一页", () => go(paging.page - 1));
    const next = button(navigation, "下一页", () => go(paging.page + 1));
    const jump = navigation.createEl("form", { cls: "weread-pagination-jump" });
    const pageInput = jump.createEl("input", { type: "number", attr: { min: "1", required: "true", "aria-label": "页码" } });
    jump.createEl("button", { type: "submit", text: "跳转" });
    jump.addEventListener("submit", (event) => {
      event.preventDefault();
      if (Number.isInteger(pageInput.valueAsNumber)) go(pageInput.valueAsNumber - 1);
    });
    const items = parent.createDiv("weread-list");
    const footer = parent.createDiv("weread-pager-footer");
    const footerPrevious = button(footer, "上一页", () => go(paging.page - 1, true));
    const footerPage = footer.createSpan({ cls: "weread-muted" });
    const footerNext = button(footer, "下一页", () => go(paging.page + 1, true));
    const go = (page: number, fromFooter = false) => {
      paging.page = page;
      render();
      if (fromFooter) {
        pager.scrollIntoView({ block: "start" });
        summary.focus({ preventScroll: true });
      }
    };
    const render = () => {
      const size = Number(paging.size);
      const pages = Math.ceil(rows.length / size);
      paging.page = Math.max(0, Math.min(paging.page, pages - 1));
      const position = `第 ${paging.page + 1} / ${pages} 页`;
      summary.setText(`${number(rows.length)} 条 · ${position}`);
      footerPage.setText(position);
      previous.disabled = footerPrevious.disabled = paging.page === 0;
      next.disabled = footerNext.disabled = paging.page === pages - 1;
      navigation.hidden = pages === 1;
      footer.hidden = pages === 1;
      pageInput.max = String(pages);
      pageInput.value = String(paging.page + 1);
      items.empty();
      draw(items, rows.slice(paging.page * size, (paging.page + 1) * size));
    };
    render();
  }

  private renderShelf(parent: HTMLElement, api: DashboardApi): void {
    const surface = parent.createDiv();
    void this.loadSection(surface, "书架", () => api.shelf(), (shelf) => {
      const items = archiveItems(shelf);
      const cards = surface.createDiv("weread-metrics");
      metric(cards, "书架条目", number(shelfCount(shelf)),
        `公开 ${number(items.filter((row) => row.private === 0).length)} · 私密 ${number(items.filter((row) => row.private === 1).length)}`);
      metric(cards, "电子书", number(shelf.books.length));
      metric(cards, "有声书", number(shelf.albums.length));
      metric(cards, "文章收藏入口", number(shelfCount(shelf) - shelf.books.length - shelf.albums.length));

      const toolbar = surface.createDiv("weread-toolbar weread-filterbar");
      const results = surface.createDiv();
      const index = items.map((row) => ({ row, searchable: [row.name, ...row.details].join(" ").toLocaleLowerCase() }));
      let alphabetical: typeof index | undefined;
      const refresh = () => {
        const archive = this.archive ? shelf.archive[Number(this.archive) - 1] : undefined;
        const bookIDs = new Set((archive?.bookIds ?? []).map(String));
        const albumIDs = new Set((archive?.albumIds ?? []).map(String));
        const query = this.shelfQuery.trim().toLocaleLowerCase();
        const source = this.shelfOrder === "title" ?
          (alphabetical ??= [...index].sort((a, b) => a.row.name.localeCompare(b.row.name, "zh-CN"))) : index;
        const matches = source.filter(({ row, searchable }) => {
          if (this.shelfKind !== "all" && row.kind !== this.shelfKind) return false;
          if (archive && !(row.kind === "book" ? bookIDs.has(row.id) : row.kind === "album" && albumIDs.has(row.id))) return false;
          return !query || searchable.includes(query);
        }).map(({ row }) => row);
        this.localPages(results, matches, this.shelfPaging, (target, page) => page.forEach((row) => {
          if (row.book) {
            const book = row.book;
            item(target, row.name, row.details, row.source, () => this.openBook(book), row.id);
          } else if (row.album) {
            this.albumRow(target, row.album, row.details.slice(albumDescription(row.album).length));
          } else {
            const content = item(target, row.name, row.details);
            const link = shelf.mp?.book && bookLink(shelf.mp.book);
            if (link) externalLink(content, link.label, link.url);
          }
        }));
        reset.disabled = !this.shelfQuery && this.shelfKind === "all" && !this.archive && this.shelfOrder === "recent";
      };
      const filter = () => { this.shelfPaging.page = 0; refresh(); };
      const search = filterInput(toolbar, "搜索书名、作者或分类", this.shelfQuery, (query) => { this.shelfQuery = query; filter(); });
      const kind = select(toolbar, "书架类型", shelfKinds, this.shelfKind, (kind) => { this.shelfKind = kind; filter(); });
      const lists = shelf.archive.map((archive, index): [string, string] => [String(index + 1), archive.name]);
      const list = select(toolbar, "筛选书单", [["", "所有书单"], ...lists], this.archive, (archive) => { this.archive = archive; filter(); });
      const order = select(toolbar, "书架排序", shelfOrders, this.shelfOrder, (order) => { this.shelfOrder = order; filter(); });
      const reset = button(toolbar, "清除筛选", () => {
        this.shelfQuery = search.value = "";
        this.shelfKind = kind.value = "all";
        this.archive = list.value = "";
        this.shelfOrder = order.value = "recent";
        filter();
        search.focus();
      }, "weread-reset-filter");
      refresh();
    });
  }

  private renderNotes(parent: HTMLElement, api: DashboardApi): void {
    const actions = parent.createDiv("weread-toolbar weread-note-actions");
    const sync = button(actions, "同步全部到本地", () => {
      sync.disabled = true;
      sync.setText("正在同步…");
      void this.actions.sync().finally(() => {
        sync.disabled = false;
        sync.setText("同步全部到本地");
      });
    }, "mod-cta");
    button(actions, "打开本地索引", () => void this.actions.openIndex());
    const body = parent.createDiv();
    void this.loadSection(body, "笔记本", () => api.notebooks(), ({ books, standalone }) => {
      const cards = body.createDiv("weread-metrics");
      const counts = books.reduce((total, row) => ({
        lines: total.lines + row.noteCount, reviews: total.reviews + row.reviewCount, bookmarks: total.bookmarks + row.bookmarkCount,
      }), { lines: 0, reviews: 0, bookmarks: 0 });
      metric(cards, "有笔记的书", number(books.length));
      metric(cards, "划线", number(counts.lines));
      metric(cards, "书内想法与点评", number(counts.reviews));
      metric(cards, "书签 · 非书籍想法", `${number(counts.bookmarks)} · ${number(standalone)}`, "微信读书提供数量");
      const toolbar = body.createDiv("weread-toolbar weread-filterbar");
      const results = body.createDiv();
      const refresh = () => {
        const query = this.noteQuery.trim().toLocaleLowerCase();
        const matches = books.filter((row) => !query ||
          `${row.book?.title ?? ""} ${row.book?.author ?? ""}`.toLocaleLowerCase().includes(query));
        if (this.noteOrder === "count") {
          const notes = (row: Notebook) => row.noteCount + row.reviewCount + row.bookmarkCount;
          matches.sort((a, b) => notes(b) - notes(a));
        }
        this.localPages(results, matches, this.notePaging, (target, page) => page.forEach((notebook) => {
          const book: LibraryBook = { bookId: notebook.bookId, ...notebook.book };
          const info = [
            `划线 ${number(notebook.noteCount)}`, `想法与点评 ${number(notebook.reviewCount)}`,
            notebook.bookmarkCount ? `书签 ${number(notebook.bookmarkCount)}` : "",
          ];
          bookRow(target, book, info, () => this.openBook(book, "notes"));
        }));
        reset.disabled = !this.noteQuery && this.noteOrder === "recent";
      };
      const filter = () => { this.notePaging.page = 0; refresh(); };
      const search = filterInput(toolbar, "搜索有笔记的书名或作者", this.noteQuery, (query) => { this.noteQuery = query; filter(); });
      const order = select(toolbar, "笔记排序", [["recent", "最近记录"], ["count", "笔记数量"]], this.noteOrder,
        (order) => { this.noteOrder = order; filter(); });
      const reset = button(toolbar, "清除筛选", () => {
        this.noteQuery = search.value = "";
        this.noteOrder = order.value = "recent";
        filter();
        search.focus();
      }, "weread-reset-filter");
      refresh();
    });
  }

  private remotePages<T, C>(
    parent: HTMLElement, label: string, get: (cursor?: C) => Promise<Page<T, C>>,
    render: (target: HTMLElement, row: T) => void, key?: (row: T) => string,
    session?: { page?: Page<T, C> },
  ): void {
    const list = parent.createDiv("weread-list");
    const controls = parent.createDiv("weread-toolbar");
    const ids = new Set<string>();
    const displayed: T[] = [];
    const show = (page: Page<T, C>) => {
      for (const item of page.items) {
        if (key) {
          const id = key(item);
          if (ids.has(id)) continue;
          ids.add(id);
        }
        render(list, item);
        displayed.push(item);
      }
      if (session) session.page = { items: [...displayed], next: page.next };
      if (!displayed.length) status(controls, `暂未找到${label}`);
      if (page.next !== undefined) button(controls, "加载更多", () => request(page.next));
    };
    const request = (cursor?: C) => {
      void this.loadSection(controls, label, () => get(cursor), show);
    };
    if (session?.page) show(session.page);
    else request();
  }

  private renderDiscover(parent: HTMLElement, api: DashboardApi): void {
    const toolbar = parent.createEl("form", { cls: "weread-toolbar weread-filterbar" });
    const input = filterInput(toolbar, "输入书名或作者", this.query);
    input.setAttrs({ maxlength: "120", "aria-label": "搜索书名或作者" });
    select(toolbar, "搜索类型", searchScopes, this.searchScope, (scope) => {
      this.searchScope = scope;
      if (this.query && input.value.trim() === this.query) search(this.query, Number(scope) as SearchScope);
    });
    toolbar.createEl("button", { type: "submit", cls: "mod-cta", text: "搜索" });
    button(toolbar, "为你推荐", () => {
      this.query = "";
      input.value = "";
      this.searchResults = undefined;
      recommendations();
    });
    const results = parent.createDiv();
    const freshResults = () => {
      results.empty();
      return results.createDiv();
    };
    const recommendations = () => {
      const surface = section(freshResults(), "为你推荐");
      const list = surface.createDiv("weread-list");
      void this.loadSection(list, "个性化推荐", () => api.recommended(), (books) => {
        if (!books.length) status(list, "暂时没有个性化推荐");
        for (const book of books) {
          bookRow(list, book, [book.category ?? "", book.reason ?? "", ...this.ratingLabels(book)], () => this.openBook(book));
        }
      });
    };
    const search = (keyword: string, scope: SearchScope, resume = false) => {
      const previous = this.searchResults;
      const session = resume && previous?.query === keyword && previous.scope === scope ? previous : { query: keyword, scope };
      this.searchResults = session;
      const surface = section(freshResults(), "搜索结果");
      this.remotePages(surface, "书籍", (cursor?: number) => api.search(keyword, scope, cursor), (target, book) => {
        bookRow(target, book, [
          book.category ?? "", ...this.ratingLabels(book),
          book.readingCount === undefined ? "" : `${number(book.readingCount)} 人在读`,
          book.soldout === 1 ? "已下架" : "",
        ], () => this.openBook(book));
      }, (book) => String(book.bookId), session);
      this.restoreViewport();
    };
    toolbar.addEventListener("submit", (event) => {
      event.preventDefault();
      const keyword = input.value.trim();
      if (!keyword || /\bwrk-[^\s]+/i.test(keyword)) {
        status(freshResults(), "请输入书名或作者");
        return;
      }
      this.query = keyword;
      search(keyword, Number(this.searchScope) as SearchScope);
    });
    if (this.query) search(this.query, Number(this.searchScope) as SearchScope, true);
    else recommendations();
  }

  private ratingLabels(book: LibraryBook): string[] {
    return [book.newRatingDetail?.title ?? "", book.newRating !== undefined && book.newRating > 0 ? `${number(book.newRating)}/100` : ""];
  }

  private renderBook(parent: HTMLElement, api: DashboardApi, view: BookView): void {
    const { book, tab } = view;
    const back = parent.createDiv("weread-toolbar weread-book-back");
    const target = this.bookHistory.at(-1);
    const control = button(back, "", () => {
      this.restoreBookId = String(book.bookId);
      this.bookView = this.bookHistory.pop();
      this.render();
    }, "weread-back-button");
    icon(control, "arrow-left");
    control.createSpan({ text: target ? "返回上一本书" : `返回${tabs.find(([id]) => id === this.tab)?.[1] ?? "面板"}` });
    const heading = parent.createDiv("weread-book-header");
    cover(heading, book.cover, true);
    const metadata = heading.createDiv();
    metadata.createEl("h2", { cls: "weread-book-title", text: bookName(book), attr: { tabindex: "-1" } });
    if (book.author) metadata.createDiv({ cls: "weread-muted", text: book.author });
    const link = bookLink(book);
    if (link) externalLink(metadata, link.label, link.url);
    this.renderTabs(parent, "单本书籍", bookTabs, tab, (section) => {
      if (view.tab === section) return;
      this.bookView = { ...view, tab: section, scrollTop: 0 };
      this.render();
      parent.querySelector<HTMLButtonElement>('nav[aria-label="单本书籍"] [aria-pressed="true"]')?.focus();
    });
    const surface = parent.createDiv("weread-book-body");
    switch (tab) {
      case "info": this.renderBookInfo(surface, api, book); break;
      case "notes": this.renderBookNotes(surface, api, view); break;
      case "highlights": this.renderHighlights(surface, api, book); break;
      case "reviews": this.renderPublicReviews(surface, api, book); break;
      case "similar": this.remotePages(surface, "相似书籍", (cursor?: SimilarCursor) => api.similar(book, cursor),
        (list, row) => bookRow(list, row, this.ratingLabels(row), () => this.openBook(row)),
        (row) => String(row.bookId),
      ); break;
    }
  }

  private renderBookInfo(parent: HTMLElement, api: DashboardApi, book: LibraryBook): void {
    const info = section(parent, "书籍详情").createDiv();
    void this.loadSection(info, "书籍详情", () => api.info(book.bookId), (data) => {
      const details = [
        data.category, data.publisher, data.translator && `译者 ${data.translator}`, ...this.ratingLabels(data),
        data.newRatingCount ? `${number(data.newRatingCount)} 人评分` : "",
        data.isbn ? `ISBN ${data.isbn}` : "",
      ];
      if (data.publishTime) {
        const published = typeof data.publishTime === "number" ? localDate(data.publishTime) : data.publishTime;
        if (published) details.push(`出版于 ${published}`);
      }
      const line = details.filter(Boolean).join(" · ");
      if (line) info.createEl("p", { cls: "weread-muted", text: line });
      expandable(info, plainText(data.intro), 240);
      const link = bookLink(data);
      if (link && !bookLink(book)) externalLink(info, link.label, link.url);
      if (!line && !data.intro) status(info, "暂无详细资料");
    });
    const progressArea = section(parent, "阅读进度").createDiv();
    void this.loadSection(progressArea, "阅读进度", () => api.progress(book.bookId), (data) => progress(progressArea, data));

    const catalog = section(parent, "章节目录").createDiv();
    void this.loadSection(catalog, "章节目录", () => api.catalog(book.bookId), (chapters) => {
      if (!chapters.length) {
        status(catalog, "暂无可用目录");
        return;
      }
      const toolbar = catalog.createDiv("weread-toolbar");
      const list = catalog.createDiv();
      const paging: Paging = { page: 0, size: "30" };
      const refresh = (query: string) => this.localPages(
        list, chapters.filter((chapter) => chapter.title?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
        paging, (target, page) => page.forEach((chapter) => {
          const row = target.createDiv("weread-chapter");
          row.style.paddingInlineStart = `${Math.max(0, Math.min(4, (chapter.level ?? 1) - 1)) * 0.85}em`;
          row.createSpan({ text: chapter.title || "未命名章节" });
          const extras = [
            chapter.wordCount ? `${number(chapter.wordCount)} 字` : "",
            chapter.price === 0 ? "免费" : chapter.paid === 1 ? "已购" : "",
          ];
          if (extras.some(Boolean)) row.createSpan({ cls: "weread-muted", text: extras.filter(Boolean).join(" · ") });
        }),
      );
      filterInput(toolbar, "搜索章节", "", (query) => { paging.page = 0; refresh(query); });
      refresh("");
    });
  }

  private renderBookNotes(parent: HTMLElement, api: DashboardApi, { book, paging }: BookView): void {
    const toolbar = parent.createDiv("weread-toolbar");
    button(toolbar, "打开本地笔记", () => void this.actions.openBookNote(String(book.bookId)));
    const note = parent.createDiv("weread-notes-preview");
    const signal = this.controller?.signal;
    void this.loadSection(note, "我的笔记", async () => {
      const row = (await api.notebooks()).books.find((entry) => String(entry.bookId) === String(book.bookId));
      if (!row) return;
      return { row, notes: await api.bookNotes(row) };
    }, (data) => {
      if (!data) {
        status(note, "这本书暂无个人笔记");
        return;
      }
      const { highlights, reviews } = data.notes;
      note.createDiv({
        cls: "weread-muted",
        text: `划线 ${number(highlights.length)} · 想法与点评 ${number(reviews.length)} · 书签 ${number(data.row.bookmarkCount)}`,
      });
      if (highlights.length !== data.row.noteCount || reviews.length !== data.row.reviewCount) {
        status(note, "详情数量与微信读书笔记概览存在差异。");
      }
      const blocks = noteBlocks(data.notes);
      if (!blocks.length) {
        status(note, "这本书暂无可导出的文字笔记");
        return;
      }
      this.localPages(note.createDiv(), blocks, paging, (target, page) => {
        this.releasePreview();
        const preview = this.addChild(new Component());
        this.preview = preview;
        const content = target.createDiv();
        void MarkdownRenderer.render(this.app, noteBlockLines(page).join("\n"), content, "", preview)
          .catch(() => {
            if (!signal?.aborted && this.contentEl.contains(content)) status(content, "笔记渲染失败，请刷新重试");
          });
      });
    });
  }

  private renderHighlights(parent: HTMLElement, api: DashboardApi, book: LibraryBook): void {
    const toolbar = parent.createDiv("weread-toolbar");
    const surface = parent.createDiv();
    const refresh = (chapter?: string) => {
      surface.empty();
      if (chapter) {
        const heat = surface.createDiv();
        void this.loadSection(heat, "本章划线热度", () => api.chapterHeat(book.bookId, chapter), (data) => {
          const underlines = data.underlines ?? [];
          const maximum = underlines.reduce((max, record) => Math.max(max, record.count ?? 0), 0);
          status(heat, `本章有 ${number(underlines.length)} 个划线位置 · 单处最多 ${number(maximum)} 人划线`);
        });
      }
      const list = surface.createDiv("weread-list");
      void this.loadSection(list, "热门划线", () => api.popular(book.bookId, chapter), ({ items, chapters }) => {
        if (!items?.length) {
          status(list, "暂无热门划线");
          return;
        }
        const names = new Map(chapters?.map((row) => [String(row.chapterUid), row.title]));
        for (const line of items) {
          const row = list.createEl("article", { cls: "weread-review" });
          row.createDiv({ cls: "weread-muted", text: [
            names.get(String(line.chapterUid)),
            line.totalCount === undefined ? "" : `${number(line.totalCount)} 人划线`,
          ].filter(Boolean).join(" · ") });
          if (line.markText) row.createEl("blockquote", { text: line.markText, cls: "weread-reading-text" });
          if (line.chapterUid != null && line.range) {
            const { chapterUid, range } = line;
            const detail = row.createEl("details", { cls: "weread-expandable" });
            detail.createEl("summary", { text: "查看这段的读者想法" });
            detail.addEventListener("toggle", () => {
              if (detail.open && !detail.querySelector(".weread-list")) {
                this.remotePages(detail, "读者想法", (cursor?: ReviewCursor) => api.highlightThoughts(book.bookId, chapterUid, range, cursor),
                  (results, thought) => reviewCard(results, thought, true),
                );
              }
            });
          }
        }
      });
    };
    void this.loadSection(toolbar, "章节选项", () => api.catalog(book.bookId), (catalog) => {
      const choices = catalog.flatMap((chapter): [string, string][] => chapter.title && chapter.chapterUid ?
        [[String(chapter.chapterUid), chapter.title]] : [],
      );
      if (choices.length) select(toolbar, "热门划线章节", [["", "整本书"], ...choices], "", (chapter) => refresh(chapter || undefined));
    });
    refresh();
  }

  private renderPublicReviews(parent: HTMLElement, api: DashboardApi, book: LibraryBook): void {
    const toolbar = parent.createDiv("weread-toolbar");
    const results = parent.createDiv();
    const refresh = (filter: string) => {
      results.empty();
      const summary = results.createDiv("weread-muted");
      const list = results.createDiv();
      this.remotePages(list, "公开点评", async (cursor?: ReviewCursor) => {
        const page = await api.publicReviews(book.bookId, Number(filter), cursor);
        if (!cursor && this.contentEl.contains(summary)) {
          summary.setText([
            page.reviewsCnt === undefined ? "" : `${number(page.reviewsCnt)} 条公开点评`, page.expert,
          ].filter(Boolean).join(" · "));
        }
        return page;
      }, (target, row) => reviewCard(target, row, false));
    };
    select(toolbar, "公开点评筛选", reviewFilters, "0", refresh);
    refresh("0");
  }
}
