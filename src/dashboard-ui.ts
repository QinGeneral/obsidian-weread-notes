import { setIcon } from "obsidian";
import { type Album, type LibraryBook, type Progress, type PublicReview } from "./dashboard-api";
import { localDate } from "./markdown";
import { safeLink } from "./weread";

const numberFormat = new Intl.NumberFormat("zh-CN");
export function number(value: number | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? numberFormat.format(value) : "—";
}

export function duration(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds > 0 && seconds < 60) return "不足 1 分钟";
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${number(hours)} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`;
}

export function bookName(book: LibraryBook): string {
  return book.title?.trim() || String(book.bookId);
}

export function button(parent: HTMLElement, text: string, click: () => void, cls?: string): HTMLButtonElement {
  const el = parent.createEl("button", { type: "button", text, cls });
  el.addEventListener("click", click);
  return el;
}

export function iconButton(parent: HTMLElement, icon: string, label: string, click: () => void): HTMLButtonElement {
  const control = button(parent, "", click, "clickable-icon");
  setIcon(control, icon);
  control.setAttrs({ "aria-label": label, title: label });
  return control;
}

export function icon(parent: HTMLElement, name: string): void {
  setIcon(parent.createSpan({ cls: "weread-icon", attr: { "aria-hidden": "true" } }), name);
}

export function select<T extends string>(
  parent: HTMLElement, label: string, choices: readonly (readonly [T, string])[], current: T, change: (value: T) => void,
): HTMLSelectElement {
  const control = parent.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
  for (const [value, text] of choices) control.createEl("option", { value, text });
  control.value = current;
  control.addEventListener("change", () => change(control.value as T));
  return control;
}

export function section(parent: HTMLElement, title: string): HTMLElement {
  const area = parent.createEl("section", { cls: "weread-section" });
  area.createEl("h2", { text: title });
  return area;
}

export function status(parent: HTMLElement, message: string): HTMLParagraphElement {
  return parent.createEl("p", { cls: "weread-status", text: message, attr: { role: "status" } });
}

export function metric(parent: HTMLElement, label: string, value: string, detail?: string, glyph?: string): void {
  const card = parent.createDiv("weread-metric");
  const heading = card.createDiv("weread-metric-label");
  if (glyph) icon(heading, glyph);
  heading.createSpan({ text: label });
  card.createDiv({ cls: "weread-metric-value", text: value });
  if (detail) card.createDiv({ cls: "weread-muted", text: detail });
}

export function externalLink(parent: HTMLElement, label: string, url?: string): void {
  const href = safeLink(url);
  if (href) parent.createEl("a", { text: label, href, attr: { target: "_blank", rel: "noopener noreferrer" } });
}

export function cover(parent: HTMLElement, url?: string, large = false): HTMLElement {
  const box = parent.createDiv({ cls: large ? "weread-cover is-large" : "weread-cover", attr: { "aria-hidden": "true" } });
  const placeholder = box.createSpan();
  setIcon(placeholder, "book-open");
  const src = safeLink(url);
  if (src?.startsWith("https:")) {
    const img = box.createEl("img", { attr: { src, loading: "lazy", alt: "", referrerpolicy: "no-referrer" } });
    img.addEventListener("error", () => img.remove(), { once: true });
  }
  return box;
}

export function item(
  parent: HTMLElement, title: string, extras: string[], picture?: string, open?: () => void, bookId?: string,
): HTMLElement {
  const row = parent.createEl("article", { cls: "weread-item" });
  cover(row, picture);
  const content = row.createDiv("weread-item-content");
  if (open) {
    const titleButton = button(content, title, open, "weread-text-button");
    if (bookId !== undefined) titleButton.dataset.wereadBookId = bookId;
    row.addClass("is-actionable");
    icon(row, "chevron-right");
    row.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      if (target?.closest?.("button, a, input, select, summary") || row.ownerDocument.getSelection()?.toString()) return;
      open();
    });
  } else content.createDiv({ cls: "weread-item-title", text: title });
  const detail = extras.filter(Boolean).join(" · ");
  if (detail) content.createDiv({ cls: "weread-muted", text: detail });
  return content;
}

export function bookRow(parent: HTMLElement, book: LibraryBook, extras: string[], open: () => void): void {
  item(parent, bookName(book), [book.author ?? "", ...extras], book.cover, open, String(book.bookId));
}

export function progress(parent: HTMLElement, data?: Progress): void {
  if (typeof data?.progress !== "number" || data.progress < 0 || data.progress > 100) {
    status(parent, "暂无阅读进度");
    return;
  }
  const row = parent.createDiv("weread-progress");
  row.createEl("progress", {
    attr: { value: String(data.progress), max: "100", "aria-label": "阅读进度" },
  });
  const details = [`${number(data.progress)}%`];
  if (data.progress === 100 && data.finishTime) details.push(`读完于 ${localDate(data.finishTime)}`);
  if (data.recordReadingTime !== undefined) details.push(`累计 ${duration(data.recordReadingTime)}`);
  if (data.updateTime) details.push(`最近阅读 ${localDate(data.updateTime)}`);
  row.createDiv({ cls: "weread-muted", text: details.join(" · ") });
}

export function albumDescription(album: Album): string[] {
  return [
    album.authorName ?? "",
    album.trackCount !== undefined ? `${number(album.trackCount)} 集` : "",
    album.finishStatus ?? "",
  ];
}

export function plainText(value?: string): string {
  return (value ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/?p(?:\s[^>]*)?>/gi, "\n")
    .replace(/<[^>]+>/g, "").trim();
}

export function expandable(parent: HTMLElement, text: string, length = 190): void {
  if (!text) return;
  if (text.length <= length) {
    parent.createEl("p", { text, cls: "weread-reading-text" });
    return;
  }
  const details = parent.createEl("details", { cls: "weread-expandable" });
  const summary = details.createEl("summary");
  summary.createSpan({ cls: "weread-excerpt", text: `${text.slice(0, length).trimEnd()}…` });
  summary.createSpan({ cls: "weread-collapse", text: "收起全文" });
  details.createEl("p", { text, cls: "weread-reading-text" });
}

export function reviewCard(parent: HTMLElement, review: PublicReview, scoped: boolean): void {
  const row = parent.createEl("article", { cls: "weread-review" });
  const star = !scoped && [20, 40, 60, 80, 100].includes(review.star ?? 0) ? `${Number(review.star) / 20}/5` : "";
  row.createDiv({
    cls: "weread-muted",
    text: [review.author?.name || "微信读书用户", star, review.chapterName, localDate(review.createTime)].filter(Boolean).join(" · "),
  });
  expandable(row, plainText(review.content || review.htmlContent));
}

export interface Bar {
  label: string;
  value: number;
}

export function timeChart(parent: HTMLElement, rows: Bar[]): void {
  const values = rows.filter(({ value }) => Number.isFinite(value) && value >= 0);
  if (!values.length) {
    status(parent, "暂无明细");
    return;
  }
  const max = Math.max(...values.map(({ value }) => value), 1);
  const chart = parent.createDiv({ cls: "weread-chart", attr: { role: "list", "aria-label": "阅读时长明细" } });
  const step = Math.max(1, Math.ceil(values.length / 7));
  values.forEach(({ value, label }, index) => {
    const description = `${label} · ${duration(value)}`;
    const node = chart.createDiv({ cls: "weread-chart-column", attr: { role: "listitem", "aria-label": description, title: description } });
    const track = node.createDiv("weread-chart-track");
    track.createDiv("weread-chart-bar").style.height = `${100 * value / max}%`;
    const tick = node.createDiv({ cls: "weread-chart-tick", text: label, attr: { "aria-hidden": "true" } });
    if (index % step !== 0 && index !== values.length - 1) tick.addClass("is-hidden");
  });
}

export function breakdown(parent: HTMLElement, title: string, rows: { label: string; detail: string }[]): void {
  if (!rows.length) return;
  const area = section(parent, title);
  for (const { label, detail } of rows) {
    const row = area.createDiv("weread-breakdown");
    row.createSpan({ text: label });
    row.createSpan({ text: detail, cls: "weread-muted" });
  }
}

export function filterInput(parent: HTMLElement, placeholder: string, value: string, change?: (value: string) => void): HTMLInputElement {
  const box = parent.createDiv("weread-filter-input");
  icon(box, "search");
  const input = box.createEl("input", { type: "search", value, attr: { placeholder, "aria-label": placeholder } });
  if (change) input.addEventListener("input", () => change(input.value));
  return input;
}
