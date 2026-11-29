# WeRead Dashboard

[中文说明](README.zh.md)

WeRead Dashboard brings your WeRead bookshelf, reading statistics, and personal notes into Obsidian. It can export your highlights and annotations as one Markdown file per book. The dashboard interface is in Chinese. This community plugin is maintained by QinGeneral and uses the official WeRead Skill 1.0.6 gateway.

## Installation

1. Use Obsidian 1.12.0 or later. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/QinGeneral/obsidian-weread-notes/releases/latest) and put them in `.obsidian/plugins/weread-notes-sync/` inside your vault.
2. Reload the vault. Enable **WeRead Dashboard** under **Settings → Community plugins**.
3. Open the plugin settings, click **添加密钥** (Add key), and paste the API key from the [official WeRead Skill page](https://weread.qq.com/r/weread-skills). Obsidian saves it under the default name `weread`. You can also choose an existing secret under **使用的密钥** (Secret in use).
4. Click the book icon in the left ribbon, **打开微信读书面板** (Open the WeRead panel), or run **打开数据面板** (Open dashboard) from the command palette.

If you launch the desktop app from a terminal and the process inherits `WEREAD_API_KEY`, the plugin can use that key for sync as well.

## Account and network requests

- Sync and live queries need a WeRead account and a Skill API key issued for that account. Obsidian secret storage holds the key. Plugin settings store only the selected secret name.
- The plugin sends the API key, plus the book ID, paging parameters, or bookstore search text required by the action, to the official gateway `https://i.weread.qq.com/api/agent/gateway`. That request loads the bookshelf, reading statistics, notes, and book information. Covers are loaded from image URLs returned by the API.
- Exported notes are Markdown files in the current vault. The dashboard cache is stored in Obsidian's local IndexedDB and can be cleared from the plugin settings.

## Dashboard

- **概览** (Overview) shows this month's reading time, bookshelf and note totals, and up to five recently read ebooks.
- **阅读统计** (Reading statistics) can be viewed by calendar week, month, year, or all history. Selecting a date opens that historical period.
- **书架** (Bookshelf) can be filtered by title, author, category, content type, and book list. Article collections have a table-of-contents entry.
- **笔记** (Notes) shows your highlights, ideas, and reviews for each book, and can open the exported local note.
- **发现** (Discover) searches ebooks and web novels and shows WeRead recommendations. Opening a book continues to its table of contents, progress, popular highlights, public reviews, and similar books.

### Cache and paging

The bookshelf, note lists, opened note bodies, reading statistics, and book details are cached on this device per vault and account. The same page uses that cache for 15 minutes. Refresh requests the current page again. If the network is unavailable, the dashboard can show a cache from the last 7 days. Bookstore search is always live. Clear this vault's cache from the plugin settings.

The bookshelf, note lists, a single book's notes, and the table of contents can be browsed at 30, 60, or 100 items per page, with a page-number field. The bookshelf and note lists keep the current page when you return to them, and start again at page one when the filter changes.

The bookshelf and notes have a control that clears the current filter, and the bookshelf can be sorted by title. Long lists can be paged from either end. Leaving a book detail restores the list position, and Discover keeps search results that have already loaded.

## Sync notes to the vault

On the dashboard **笔记** (Notes) page, click **同步全部到本地** (Sync all locally), or run **同步全部笔记** (Sync all notes) from the command palette. Notes are exported to `微信读书笔记/` in the vault by default.

- Markdown is organized by chapter. An idea tied to a position is placed after the matching highlight. Reviews of the whole book are shown separately. The index lists each book, its counts, and items that need another look.
- Syncing again updates only the content between the two `weread-notes-sync` markers. You can write your own notes under **我的整理** (My notes). Keep the book ID at the end of the file name so the plugin can find the same file after the title changes.
- You can cancel a sync from the command palette. Files already saved remain usable. The next sync checks each book again.
- The official gateway currently returns only the counts of bookmarks and non-book ideas. Attachment files are not downloaded separately. Markdown keeps the text returned by the API.

## Build from source

```sh
npm ci
npm run build
```

The files required for installation are `main.js`, `manifest.json`, and `styles.css`. The WeRead API is documented in the [official WeRead Skill](https://github.com/Tencent/WeChatReading).

## License

[MIT](LICENSE)
