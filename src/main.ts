import {
  App, FileSystemAdapter, Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, TFolder,
  Vault, requestUrl,
} from "obsidian";
import { DashboardApi } from "./dashboard-api";
import { DashboardCache } from "./dashboard-cache";
import { DASHBOARD_VIEW, WeReadDashboard } from "./dashboard";
import { fileSuffix, INDEX_NAME, mergeManaged } from "./markdown";
import { PLUGIN_UNLOADED, syncNotes, type SyncStore, type WriteResult } from "./sync";
import { GATEWAY, type Transport, WeRead } from "./weread";

interface Settings {
  folder: string;
  secret: string;
}

const defaults: Settings = { folder: "微信读书笔记", secret: "" };
const DEFAULT_SECRET = "weread";

function isApiKey(value: string): boolean {
  return /^wrk-[^\s]+$/.test(value);
}

function folderPath(input: string): string {
  const path = input.trim();
  const segments = path.split("/");
  if (segments.some((part) => !part || part.startsWith(".") || part.endsWith(".") ||
    part.trim() !== part || /[<>:"\\|?*]/.test(part) || [...part].some((char) => char.charCodeAt(0) < 32))) {
    throw new Error("请填写库内的相对文件夹路径，例如「阅读/微信读书笔记」");
  }
  return segments.join("/");
}

class VaultStore implements SyncStore {
  private readonly existing = new Map<string, string>();

  constructor(private readonly vault: Vault, private readonly folder: TFolder) {
    for (const file of folder.children) {
      if (!(file instanceof TFile) || file.extension !== "md") continue;
      const split = file.name.lastIndexOf(" · ");
      if (split !== -1) {
        const suffix = file.name.slice(split);
        this.existing.set(suffix, this.existing.has(suffix) ? "" : file.name);
      }
    }
  }

  findBook(bookId: string): string | undefined {
    const name = this.existing.get(fileSuffix(bookId));
    if (name === "") throw new Error("导出目录里有多个文件使用相同的书籍 ID");
    return name;
  }

  async write(name: string, owner: string, markdown: string, createOnly = false): Promise<WriteResult> {
    const path = `${this.folder.path}/${name}`;
    const file = this.vault.getAbstractFileByPath(path);
    if (!file) {
      await this.vault.create(path, mergeManaged(undefined, owner, markdown));
      return "created";
    }
    if (createOnly || !(file instanceof TFile)) throw new Error("文件路径冲突，已有文件已保留");
    const current = await this.vault.read(file);
    if (mergeManaged(current, owner, markdown) === current) return "unchanged";
    await this.vault.process(file, (latest) => mergeManaged(latest, owner, markdown));
    return "updated";
  }
}

const transport: Transport = async (key, body) => {
  const response = await requestUrl({
    url: GATEWAY,
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    contentType: "application/json",
    body,
    throw: false,
  });
  return {
    status: response.status,
    text: response.text,
    retryAfter: response.headers["retry-after"] ?? response.headers["Retry-After"],
  };
};

export default class WeReadNotesPlugin extends Plugin {
  settings = { ...defaults };
  private controller?: AbortController;
  private status?: Notice;
  private dashboardCache?: DashboardCache;

  async onload(): Promise<void> {
    const stored = await this.loadData() as Partial<Settings> | null;
    this.settings = {
      folder: typeof stored?.folder === "string" ? stored.folder : defaults.folder,
      secret: typeof stored?.secret === "string" ? stored.secret : defaults.secret,
    };
    const { vault } = this.app;
    const vaultId = vault.adapter instanceof FileSystemAdapter ? vault.adapter.getBasePath() : vault.getName();
    const cache = this.dashboardCache = new DashboardCache(vaultId);
    this.registerView(DASHBOARD_VIEW, (leaf) => new WeReadDashboard(leaf, {
      pluginName: this.manifest.name,
      connect: (signal, forceRefresh, onResult) => {
        const key = this.apiKey();
        return isApiKey(key) ? new DashboardApi(key, transport, signal, cache, forceRefresh, onResult) : undefined;
      },
      openIndex: () => this.openIndex(true),
      openBookNote: (id) => this.openBookNote(id),
      sync: () => this.sync(),
    }));
    this.addSettingTab(new WeReadSettings(this.app, this));
    this.addRibbonIcon("book-open", "打开微信读书面板", () => void this.openDashboard());
    this.addRibbonIcon("download", "同步微信读书笔记", () => void this.sync());
    this.addCommand({ id: "open-dashboard", name: "打开数据面板", callback: () => void this.openDashboard() });
    this.addCommand({ id: "sync-all", name: "同步全部笔记", callback: () => void this.sync() });
    this.addCommand({ id: "open-index", name: "打开笔记索引", callback: () => void this.openIndex() });
    this.addCommand({
      id: "cancel-sync", name: "取消当前同步",
      checkCallback: (checking) => {
        if (!this.controller || this.controller.signal.aborted) return false;
        if (!checking) {
          this.status?.setMessage("微信读书正在取消同步…");
          this.controller.abort();
        }
        return true;
      },
    });
  }

  async clearDashboardCache(): Promise<void> {
    const cleared = await this.dashboardCache?.clear();
    new Notice(cleared ? "已清除本库的微信读书数据缓存" : "暂时无法清除磁盘缓存");
  }

  onunload(): void {
    this.controller?.abort(PLUGIN_UNLOADED);
    this.status?.hide();
  }

  async openDashboard(): Promise<void> {
    const { workspace } = this.app;
    try {
      let leaf = workspace.getLeavesOfType(DASHBOARD_VIEW)[0];
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: DASHBOARD_VIEW, active: true });
      }
      await workspace.revealLeaf(leaf);
      workspace.setActiveLeaf(leaf, { focus: true });
    } catch {
      new Notice("微信读书数据面板暂时无法打开");
    }
  }

  async openIndex(newTab = false): Promise<void> {
    try {
      const path = `${folderPath(this.settings.folder)}/${INDEX_NAME}`;
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error("请先同步微信读书笔记");
      await this.app.workspace.getLeaf(newTab ? "tab" : false).openFile(file, { active: true });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "无法打开笔记索引", 6000);
    }
  }

  private async openBookNote(bookId: string): Promise<void> {
    try {
      const path = folderPath(this.settings.folder);
      const vault = this.app.vault;
      const folder = vault.getAbstractFileByPath(path);
      const name = folder instanceof TFolder ? new VaultStore(vault, folder).findBook(bookId) : undefined;
      const file = name ? vault.getAbstractFileByPath(`${path}/${name}`) : null;
      if (!(file instanceof TFile)) throw new Error("请先同步这本书的笔记到本地");
      await this.app.workspace.getLeaf("tab").openFile(file, { active: true });
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "无法打开本地笔记", 6000);
    }
  }

  private async openStore(path: string): Promise<VaultStore> {
    const vault = this.app.vault;
    let current: TFolder = vault.getRoot();
    for (const name of path.split("/")) {
      const segment = current.isRoot() ? name : `${current.path}/${name}`;
      const target = vault.getAbstractFileByPath(segment) ?? await vault.createFolder(segment);
      if (!(target instanceof TFolder)) throw new Error(`路径「${segment}」已被文件占用`);
      current = target;
    }
    return new VaultStore(vault, current);
  }

  private apiKey(): string {
    if (this.settings.secret) return this.app.secretStorage.getSecret(this.settings.secret)?.trim() ?? "";
    const saved = this.app.secretStorage.getSecret(DEFAULT_SECRET)?.trim();
    if (saved) return saved;
    if (!Platform.isDesktopApp) return "";
    const desktop = window as Window & { process?: { env?: Record<string, string | undefined> } };
    return desktop.process?.env?.WEREAD_API_KEY?.trim() ?? "";
  }

  async sync(): Promise<void> {
    if (this.controller) {
      new Notice("微信读书同步正在进行");
      return;
    }
    const key = this.apiKey();
    if (!isApiKey(key)) {
      new Notice(`请在「${this.manifest.name}」插件设置中添加或选择 API Key`, 8500);
      return;
    }

    const controller = new AbortController();
    this.controller = controller;
    const status = new Notice("正在读取微信读书笔记本…", 0);
    this.status = status;
    try {
      const folder = folderPath(this.settings.folder);
      const report = await syncNotes(
        new WeRead(key, transport, controller.signal),
        () => this.openStore(folder),
        (done, total, saved) => {
          if (!controller.signal.aborted) status.setMessage(`微信读书同步 ${done}/${total} 本 · 已保存 ${saved} 本`);
        },
        controller.signal,
      );
      const { created, updated, unchanged } = report.written;
      const issues = report.entries.filter((entry) => entry.issue).length;
      const summary = `新建 ${created} · 更新 ${updated} · 无变化 ${unchanged}`;
      if (report.stopped || issues) {
        new Notice(`微信读书同步未完成\n${summary}\n待复核 ${issues} 本 · 详情见笔记索引`, 12_000);
      } else {
        new Notice(`微信读书同步完成\n${summary}`, 8500);
      }
      if (report.upgradeAvailable) new Notice("微信读书提示有新版 Skill。详情见笔记索引。", 8500);
    } catch (error) {
      if (controller.signal.reason !== PLUGIN_UNLOADED) {
        const message = controller.signal.aborted ? "用户取消" : error instanceof Error ? error.message : "发生错误";
        new Notice(`微信读书同步中止 · ${message}`, 12_000);
      }
    } finally {
      status.hide();
      this.status = undefined;
      this.controller = undefined;
    }
  }
}

interface SettingDefinition {
  name: string;
  render: (setting: Setting) => void;
}

class WeReadSettings extends PluginSettingTab {
  constructor(app: App, private readonly plugin: WeReadNotesPlugin) {
    super(app, plugin);
  }

  /** Indexed by Obsidian 1.13 settings search. Older versions keep using display(). */
  getSettingDefinitions(): SettingDefinition[] {
    const definitions: SettingDefinition[] = [
      { name: "API Key", render: (setting) => this.renderApiKey(setting) },
    ];
    if (this.hasSecretChoice()) {
      definitions.push({ name: "使用的密钥", render: (setting) => this.renderSecretChoice(setting) });
    }
    definitions.push(
      { name: "导出文件夹", render: (setting) => this.renderFolder(setting) },
      { name: "同步笔记", render: (setting) => this.renderSync(setting) },
      { name: "数据面板缓存", render: (setting) => this.renderCache(setting) },
    );
    return definitions;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const definition of this.getSettingDefinitions()) {
      definition.render(new Setting(containerEl));
    }
  }

  private refreshSettings(): void {
    const tab = this as PluginSettingTab & { update?: () => void };
    tab.update?.();
    this.display();
  }

  private hasSecretChoice(): boolean {
    const selected = this.plugin.settings.secret;
    const otherNames = this.app.secretStorage.listSecrets().filter((name) => name !== DEFAULT_SECRET);
    return otherNames.length > 0 || Boolean(selected && selected !== DEFAULT_SECRET);
  }

  private renderApiKey(setting: Setting): void {
    const keyHelp = createFragment((fragment) => {
      fragment.append("在 ");
      fragment.createEl("a", {
        text: "微信读书官方页面",
        href: "https://weread.qq.com/r/weread-skills",
      });
      fragment.append(`获取 API Key。添加时会自动保存为「${DEFAULT_SECRET}」。`);
    });
    const hasDefault = Boolean(this.app.secretStorage.getSecret(DEFAULT_SECRET));
    setting.setName("API Key").setDesc(keyHelp)
      .addButton((button) => button.setButtonText(hasDefault ? "更新密钥" : "添加密钥")
        .onClick(() => new WeReadKeyModal(this.app, this.plugin, () => this.refreshSettings()).open()));
  }

  private renderSecretChoice(setting: Setting): void {
    const selected = this.plugin.settings.secret;
    const otherNames = this.app.secretStorage.listSecrets().filter((name) => name !== DEFAULT_SECRET);
    setting.setName("使用的密钥")
      .addDropdown((field) => {
        field.addOption("", `默认（${DEFAULT_SECRET}）`);
        for (const name of otherNames) field.addOption(name, name);
        if (selected && selected !== DEFAULT_SECRET && !otherNames.includes(selected)) {
          field.addOption(selected, `${selected}（未找到）`);
        }
        field.setValue(selected === DEFAULT_SECRET ? "" : selected).onChange(async (value) => {
          this.plugin.settings.secret = value;
          await this.plugin.saveData(this.plugin.settings);
        });
      });
  }

  private renderFolder(setting: Setting): void {
    setting.setName("导出文件夹").setDesc("相对于当前 Obsidian 库的路径。")
      .addText((field) => field.setPlaceholder(defaults.folder)
        .setValue(this.plugin.settings.folder).onChange(async (value) => {
          this.plugin.settings.folder = value.trim() || defaults.folder;
          await this.plugin.saveData(this.plugin.settings);
        }));
  }

  private renderSync(setting: Setting): void {
    setting.setName("同步笔记")
      .addButton((button) => button.setButtonText("开始同步").setCta().onClick(() => this.plugin.sync()))
      .addButton((button) => button.setButtonText("打开索引").onClick(() => this.plugin.openIndex()));
  }

  private renderCache(setting: Setting): void {
    setting.setName("数据面板缓存")
      .setDesc("缓存保存在这台设备，已导出的 Markdown 独立保存在库内。")
      .addButton((button) => button.setButtonText("清除本库缓存").onClick(() => this.plugin.clearDashboardCache()));
  }
}

class WeReadKeyModal extends Modal {
  constructor(app: App, private readonly plugin: WeReadNotesPlugin, private readonly refresh: () => void) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("微信读书 API Key");
    const form = this.contentEl.createEl("form");
    const field = form.createEl("input", {
      type: "password",
      attr: { placeholder: "wrk-…", "aria-label": "微信读书 API Key", autocomplete: "off" },
    });
    field.focus();
    const actions = form.createDiv("modal-button-container");
    actions.createEl("button", { type: "button", text: "取消" }).onclick = () => this.close();
    const save = actions.createEl("button", { type: "submit", text: "保存", cls: "mod-cta" });
    const submitKey = async () => {
      const key = field.value.trim();
      if (!isApiKey(key)) {
        new Notice("请粘贴以 wrk- 开头的完整 API Key");
        return;
      }
      save.disabled = true;
      try {
        this.app.secretStorage.setSecret(DEFAULT_SECRET, key);
        if (this.plugin.settings.secret) {
          this.plugin.settings.secret = "";
          await this.plugin.saveData(this.plugin.settings);
        }
        this.close();
        this.refresh();
        new Notice("已保存微信读书密钥");
      } catch {
        save.disabled = false;
        new Notice("保存密钥时出错，请重试");
      }
    };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void submitKey();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
