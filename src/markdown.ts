import { bookLink, type BookNotes, type Highlight, type Notebook, type Review } from "./weread";

export const INDEX_NAME = "笔记索引.md";
export const INDEX_OWNER = "index";
const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

export function bookOwner(bookId: string): string {
  return `book:${bookId}`;
}

function urlPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function fileSuffix(bookId: string): string {
  return ` · ${urlPart(bookId)}.md`;
}

export function bookFileName(title: string, bookId: string): string {
  const noControls = [...title.normalize("NFC")].map((char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? " " : char;
  }).join("");
  const cleaned = noControls.replace(/[<>:"/\\|?*#[\]^]/g, " ")
    .replace(/\s+/g, " ").replace(/^[ .]+|[ .]+$/g, "");
  return ([...cleaned].slice(0, 48).join("").trimEnd() || "未命名") + fileSuffix(bookId);
}

function escapeMarkdown(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]~$%|#^!]/g, "\\$&");
}

function inline(text: string): string {
  return escapeMarkdown(text.replace(/\s+/g, " ").trim());
}

function textLines(text: string): string[] {
  return text.replace(/<br\s*\/?>/gi, "\n").replace(/\r\n?/g, "\n").split("\n")
    .map((line) => escapeMarkdown(line).replace(/^([+-])(?=\s|$)/, "\\$1")
      .replace(/^(\d+)([.)])(?=\s)/, "$1\\$2")
      .replace(/^ {4,}|^\t+/, (indent) => "&nbsp;".repeat(indent.replace(/\t/g, "    ").length)));
}

function quote(text: string): string[] {
  return textLines(text).map((line) => line ? `> ${line}` : ">");
}

export function localDate(seconds?: number): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  if (!Number.isFinite(date.getTime())) return "";
  return dateFormat.format(date);
}

function label(name: string, seconds?: number): string {
  return [name, localDate(seconds)].filter(Boolean).join(" · ");
}

type Entry = Highlight | Review;
type Group = { title: string; order: number; highlights: Highlight[]; reviews: Review[] };

function locationOrder(entry: Entry): number {
  const range = entry.range?.match(/^\d+/)?.[0];
  return range === undefined ? Infinity : Number(range);
}

function compareEntries(a: Entry, b: Entry): number {
  return (locationOrder(a) - locationOrder(b)) || (a.createTime ?? 0) - (b.createTime ?? 0) ||
    String("bookmarkId" in a ? a.bookmarkId : a.reviewId)
      .localeCompare(String("bookmarkId" in b ? b.bookmarkId : b.reviewId));
}

function sortIntoChapters(notes: BookNotes): Group[] {
  const uidByIndex = new Map<number, string>();
  const groups = new Map<string, Group>();
  for (const chapter of [...notes.chapters, ...notes.highlights]) {
    if (chapter.chapterUid != null && chapter.chapterIdx != null) {
      uidByIndex.set(chapter.chapterIdx, String(chapter.chapterUid));
    }
  }
  const chapters = new Map(notes.chapters.map((chapter) => [String(chapter.chapterUid), chapter]));
  function group(entry: Entry): Group {
    const chapterName = "reviewId" in entry ? entry.chapterName : undefined;
    const uid = entry.chapterUid == null || String(entry.chapterUid) === "0" ? undefined : String(entry.chapterUid);
    const idx = entry.chapterIdx;
    const hasLocation = Boolean(uid || chapterName || entry.range || (idx != null && idx > 0));
    const chapterUid = uid ?? (hasLocation && idx != null ? uidByIndex.get(idx) : undefined);
    const key = chapterUid != null ? `uid:${chapterUid}` : hasLocation ? `idx:${idx ?? chapterName}` : "book";
    let selected = groups.get(key);
    if (!selected) {
      const chapter = chapterUid != null ? chapters.get(chapterUid) : undefined;
      const title = chapter?.title || chapterName ||
        (hasLocation ? `章节 ${idx ?? chapterUid ?? "未标注"}` : "全书或未标注章节");
      selected = {
        title,
        order: hasLocation ? chapter?.chapterIdx ?? idx ?? Infinity : -1,
        highlights: [],
        reviews: [],
      };
      groups.set(key, selected);
    }
    return selected;
  }
  for (const entry of notes.highlights) group(entry).highlights.push(entry);
  for (const entry of notes.reviews) group(entry).reviews.push(entry);
  return [...groups.values()].sort((a, b) => (a.order - b.order) || a.title.localeCompare(b.title, "zh-CN"));
}

function reviewLines(review: Review, linked: boolean): string[] {
  const kind = review.range || review.abstract ? "划线想法" : review.chapterName ? "章节点评" : "个人点评";
  const lines = [`**${label(kind, review.createTime)}**`, ""];
  if (!linked && review.abstract?.trim()) lines.push(...quote(review.abstract), "");
  if (review.content?.trim()) lines.push(...textLines(review.content), "");
  if (review.star != null && review.star >= 1 && review.star <= 5) lines.push(`评分 ${review.star}/5`, "");
  return lines;
}

interface NoteBlock {
  chapter: { title: string };
  lines: string[];
}

export function noteBlocks(notes: BookNotes): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const group of sortIntoChapters(notes)) {
    const reviewsAt = new Map<string, Review[]>();
    for (const review of group.reviews.sort(compareEntries)) {
      if (!review.range) continue;
      const matching = reviewsAt.get(review.range) ?? [];
      matching.push(review);
      reviewsAt.set(review.range, matching);
    }
    const renderedReviews = new Set<Review>();
    for (const highlight of group.highlights.sort(compareEntries)) {
      const lines = [`**${label("划线", highlight.createTime)}**`, ""];
      if (highlight.markText) lines.push(...quote(highlight.markText), "");
      const related = highlight.range ? reviewsAt.get(highlight.range) ?? [] : [];
      for (const review of related) {
        if (renderedReviews.has(review)) continue;
        lines.push(...reviewLines(review, Boolean(highlight.markText) &&
          (!review.abstract || highlight.markText?.trim() === review.abstract.trim())));
        renderedReviews.add(review);
      }
      blocks.push({ chapter: group, lines });
    }
    for (const review of group.reviews) {
      if (!renderedReviews.has(review)) blocks.push({ chapter: group, lines: reviewLines(review, false) });
    }
  }
  return blocks;
}

export function noteBlockLines(blocks: NoteBlock[]): string[] {
  const lines: string[] = [];
  let chapter: NoteBlock["chapter"] | undefined;
  for (const block of blocks) {
    if (block.chapter !== chapter) {
      chapter = block.chapter;
      lines.push("", `## ${inline(chapter.title)}`, "");
    }
    lines.push(...block.lines);
  }
  return lines;
}

export function bookMarkdown(notebook: Notebook, notes: BookNotes, warning = ""): string {
  const lines = [
    `# ${inline(notes.book.title || String(notebook.bookId))}`, "",
    `- 书籍 ID：${inline(String(notebook.bookId))}`,
    `- 划线：${notes.highlights.length} · 个人想法／点评：${notes.reviews.length} · 书签：${notebook.bookmarkCount} 个`,
  ];
  if (notes.book.author) lines.splice(2, 0, `- 作者：${inline(notes.book.author)}`);
  const link = bookLink(notes.book);
  if (link) lines.push(`- [${link.label}](<${link.url.replace(/[<>\s]/g, (char) => encodeURIComponent(char))}>)`);
  if (warning) lines.push("", `> 本次同步存在数量差异。 ${inline(warning)}`);
  const blocks = noteBlocks(notes);
  if (!blocks.length) lines.push("", "这本书暂无可导出的文字笔记。");
  return [...lines, ...noteBlockLines(blocks)].join("\n").trimEnd();
}

export interface IndexEntry {
  title: string;
  fileName?: string;
  highlights: number;
  reviews: number;
  bookmarks: number;
  issue?: string;
}

export interface IndexReport {
  entries: IndexEntry[];
  standalone: number;
  expectedHighlights: number;
  expectedReviews: number;
  stopped?: string;
  upgradeAvailable: boolean;
}

export function indexMarkdown(report: IndexReport): string {
  const { entries, standalone, stopped, expectedHighlights, expectedReviews } = report;
  const saved = entries.filter((entry) => entry.fileName);
  const issues = entries.filter((entry) => entry.issue);
  const sum = (key: "highlights" | "reviews" | "bookmarks", rows = saved) =>
    rows.reduce((total, entry) => total + entry[key], 0);
  const lines = [
    "# 微信读书笔记索引", "",
    `- 导入：${saved.length} / ${entries.length} 本书`,
    `- 划线：${sum("highlights")} / ${expectedHighlights}`,
    `- 个人想法／点评：${sum("reviews")} / ${expectedReviews}`,
    `- 仅有统计数量的内容：书签 ${sum("bookmarks", entries)} 个，非书籍想法 ${standalone} 条。`,
    "- 外部图片等附件保留接口提供的正文信息，文件本身未下载。",
  ];
  if (stopped) lines.push(`- 同步中断：${inline(stopped)}`);
  if (report.upgradeAvailable) lines.push("- 微信读书提示有新版 Skill，本次同步已使用当前回包。");
  if (issues.length) {
    lines.push("", "## 需要复核", "");
    for (const entry of issues) lines.push(`- ${inline(entry.title)}：${inline(entry.issue ?? "")}`);
  }
  if (saved.length) {
    lines.push("", "## 书籍", "");
    for (const entry of [...saved].sort((a, b) => a.title.localeCompare(b.title, "zh-CN"))) {
      // Obsidian resolves Markdown paths with decodeURI, which leaves reserved characters encoded.
      const destination = encodeURI(entry.fileName ?? "").replace(/&/g, "&amp;");
      lines.push(`- [${inline(entry.title)}](<${destination}>) · 划线 ${entry.highlights} · 想法／点评 ${entry.reviews}`);
    }
  }
  return lines.join("\n");
}

export function mergeManaged(current: string | undefined, owner: string, markdown: string): string {
  const safeOwner = urlPart(owner).replace(/-/g, "%2D");
  const start = `<!-- weread-notes-sync:begin ${safeOwner} -->`;
  const end = `<!-- weread-notes-sync:end ${safeOwner} -->`;
  const eol = current?.includes("\r\n") ? "\r\n" : "\n";
  const region = `${start}\n\n${markdown}\n\n${end}`.replace(/\n/g, eol);
  if (current === undefined) {
    return region + eol + (owner === INDEX_OWNER ? "" : `${eol}## 我的整理${eol}${eol}`);
  }
  const from = current.indexOf(start);
  const to = current.indexOf(end);
  const onOwnLine = (index: number, marker: string): boolean =>
    (index === 0 || current[index - 1] === "\n") &&
    (index + marker.length === current.length || current.startsWith(eol, index + marker.length));
  if (from < 0 || to <= from || !onOwnLine(from, start) || !onOwnLine(to, end) ||
      current.indexOf(start, from + start.length) !== -1 || current.indexOf(end, to + end.length) !== -1) {
    throw new Error("同名文件的同步标记缺失或有冲突，请检查后再同步");
  }
  return current.slice(0, from) + region + current.slice(to + end.length);
}
