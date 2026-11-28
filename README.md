# WeRead Dashboard · 微信读书

WeRead Dashboard brings your WeRead bookshelf, reading statistics, and personal notes into Obsidian. It can export your highlights and annotations as one Markdown file per book. The dashboard interface is in Chinese.

## Installation

1. Use Obsidian 1.12.0 or later. For manual installation, download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/QinGeneral/obsidian-weread-notes/releases/latest) and put them in `.obsidian/plugins/weread-notes-sync/` inside your vault.
2. Reload Obsidian and enable **WeRead Dashboard** under **Settings → Community plugins**.
3. Open the plugin settings, click **添加密钥** (Add key), and paste the API key from the [WeRead Skill page](https://weread.qq.com/r/weread-skills).

## Usage

Click the book icon in the left ribbon to open the dashboard. Browse your bookshelf and reading statistics, or choose **笔记** (Notes) → **同步全部到本地** (Sync all locally) to export your notes into your vault.

The plugin requires a WeRead account and sends the API key and request parameters to the official WeRead gateway for live data. Book covers load from image URLs supplied by WeRead. Exports stay in your vault, and the dashboard's cache is stored locally in Obsidian.

## 中文说明

在 Obsidian 查看微信读书数据，并把本人的划线、想法和点评同步成每书一篇的 Markdown。这是由 QinGeneral 维护的社区插件，接入微信读书官方 WeRead Skill 1.0.6 的网关。

## 安装

1. 使用 Obsidian 1.12.0 或更新版本。从 [GitHub Releases](https://github.com/QinGeneral/obsidian-weread-notes/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`，放入目标库的 `.obsidian/plugins/weread-notes-sync/`。
2. 重新打开库。在「设置 → 第三方插件」里启用 **WeRead Dashboard**。
3. 打开插件设置，点击「添加密钥」，粘贴 [微信读书官方页面](https://weread.qq.com/r/weread-skills)提供的 API Key。Obsidian 会以 `weread` 为默认名称保存它。已有密钥也可以在「使用的密钥」中选择。
4. 点击左侧的书本图标「打开微信读书面板」，或在命令面板搜索「打开数据面板」。

如果从终端启动桌面版 Obsidian，且应用进程继承了 `WEREAD_API_KEY` 环境变量，也可直接同步。

## 账号与网络请求

- 使用同步和联网查询需要微信读书账号及该账号签发的 Skill API Key。Obsidian 密钥存储保存 Key，插件设置记录所选的密钥名称。
- 插件将 API Key 和操作需要的书籍 ID、分页参数或书城搜索内容发送给微信读书官方网关 `https://i.weread.qq.com/api/agent/gateway`，用于获取书架、阅读统计、笔记和书籍信息。封面由接口返回的图片地址加载。
- 导出笔记是当前库中的 Markdown 文件。面板缓存保存在本机 Obsidian 应用的 IndexedDB 中，可以在插件设置里清除。

## 数据面板

- **概览**展示本月阅读时长、书架和笔记总数，以及最近阅读的最多 5 本电子书。
- **阅读统计**可以按自然周、自然月、自然年或全部历史查看。选中一个日期可以查看对应的历史周期。
- **书架**支持按书名、作者、分类、内容类型与书单筛选。文章收藏提供目录入口。
- **笔记**支持按书查看个人划线、想法和点评，也可打开已经导出的本地版本。
- **发现**支持搜索电子书和网文，并查看微信读书的个性化推荐。打开书籍可继续查看目录、进度、热门划线、公开点评和相似书籍。

### 缓存与分页

书架、笔记列表及已查看的笔记正文、阅读统计和书籍详情会按库及账号保存在本机应用缓存里。15 分钟内打开相同页面会优先使用缓存。刷新按钮重新请求当前页面，暂时连不上时可显示 7 天内的缓存。书城搜索实时请求。可在插件设置中清除本库缓存。

书架、笔记列表、单本书笔记和章节目录可按每页 30、60 或 100 条浏览，支持输入页码跳转。书架和笔记列表切换回来时保留当前页，改动筛选条件时从第一页开始。

书架和笔记支持一键清除筛选，书架也可以按书名排序。长列表首尾都能翻页，进入书籍详情后返回会恢复列表位置，发现页会保留已加载的搜索结果。

## 同步本地笔记

在数据面板的「笔记」页面点「同步全部到本地」，或在命令面板搜索「同步全部笔记」。默认导出到库内的 `微信读书笔记/`。

- Markdown 按章节组织。位置匹配的想法放在对应划线之后，整本书评单独展示。索引列出各书、条数和本次需要复核的项目。
- 重新同步会更新文件中两个 `weread-notes-sync` 标记之间的内容。你可以在「我的整理」里写自己的笔记。保留文件名末尾的书籍 ID，便于插件在改过标题后继续找到同一份文件。
- 可以在命令面板取消同步。已经保存的文件可以继续使用，重新同步会逐本复核。
- 官方网关目前只返回书签和非书籍想法的数量。附件文件没有独立下载步骤；Markdown 保留接口返回的正文信息。

## 从源码构建

```sh
npm ci
npm run build
```

安装所需的文件为 `main.js`、`manifest.json` 和 `styles.css`。微信读书接口见[官方 WeRead Skill](https://github.com/Tencent/WeChatReading)。

## License · 许可证

[MIT](LICENSE)
