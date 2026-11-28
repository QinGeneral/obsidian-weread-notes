const databaseName = "weread-notes-dashboard-v1";
const storeName = "responses";
const freshFor = 15 * 60_000;
const retainFor = 7 * 24 * 60 * 60_000;
const memoryLimit = 24;
const diskLimit = 160;

type CacheEntry<T> = { id: string; savedAt: number; value: T };
export type CacheResult = { source: "live" | "cache" | "stale"; savedAt: number };

async function fingerprint(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class DashboardCache {
  private readonly memory = new Map<string, CacheEntry<unknown>>();
  private database?: Promise<IDBDatabase | undefined>;
  private vaultScope?: Promise<string | undefined>;
  private revision = 0;
  private writes = 0;

  constructor(private readonly vaultId: string) {}

  forAccount(apiKey: string): Promise<string | undefined> {
    return Promise.all([this.vaultPrefix(), fingerprint(apiKey)]).then(([prefix, hash]) =>
      prefix ? `${prefix}${hash}/` : undefined,
    ).catch(() => undefined);
  }

  private vaultPrefix(): Promise<string | undefined> {
    return this.vaultScope ??= fingerprint(this.vaultId).then((hash) => `${hash}/`).catch(() => undefined);
  }

  private open(): Promise<IDBDatabase | undefined> {
    return this.database ??= new Promise<IDBDatabase | undefined>((resolve) => {
      try {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore(storeName, { keyPath: "id" });
          store.createIndex("savedAt", "savedAt");
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            this.database = undefined;
          };
          resolve(db);
        };
        request.onerror = request.onblocked = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  private async transaction<T>(
    mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> {
    const db = await this.open();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const request = run(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = tx.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  private remember<T>(row: CacheEntry<T>): void {
    this.memory.delete(row.id);
    this.memory.set(row.id, row);
    if (this.memory.size > memoryLimit) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
  }

  private async get<T>(id: string, revision: number): Promise<CacheEntry<T> | undefined> {
    const row = (this.memory.get(id) ?? await this.transaction("readonly", (store) => store.get(id))) as CacheEntry<T> | undefined;
    if (!row || revision !== this.revision || !Number.isFinite(row.savedAt) || Date.now() - row.savedAt > retainFor) return;
    this.remember(row);
    return row;
  }

  private async trim(): Promise<void> {
    await this.transaction("readwrite", (store) => {
      const count = store.count();
      let remaining = 0;
      count.onsuccess = () => { remaining = count.result; };
      const cursor = store.index("savedAt").openCursor();
      const expiredBefore = Date.now() - retainFor;
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (row && (Number(row.key) < expiredBefore || remaining > diskLimit)) {
          row.delete();
          remaining--;
          row.continue();
        }
      };
      return count;
    });
  }

  async read<T>(
    scope: Promise<string | undefined>, key: unknown[], force: boolean, signal: AbortSignal,
    request: () => Promise<T>, onResult: (result: CacheResult) => void, allowFallback: (error: unknown) => boolean,
  ): Promise<T> {
    const revision = this.revision;
    const prefix = await scope;
    signal.throwIfAborted();
    const id = prefix ? prefix + JSON.stringify(key) : undefined;
    const saved = id ? await this.get<T>(id, revision) : undefined;
    signal.throwIfAborted();
    const fresh = saved && Date.now() - saved.savedAt < freshFor;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (saved && ((!force && fresh) || offline)) {
      onResult({ source: fresh && !force ? "cache" : "stale", savedAt: saved.savedAt });
      return saved.value;
    }
    let value: T;
    try {
      value = await request();
    } catch (error) {
      signal.throwIfAborted();
      if (!saved || revision !== this.revision || !allowFallback(error)) throw error;
      onResult({ source: "stale", savedAt: saved.savedAt });
      return saved.value;
    }
    signal.throwIfAborted();
    const savedAt = Date.now();
    if (id && revision === this.revision) {
      const row = { id, savedAt, value };
      this.remember(row);
      await this.transaction("readwrite", (store) => store.put(row));
      if (this.writes++ % 16 === 0) void this.trim();
    }
    signal.throwIfAborted();
    onResult({ source: "live", savedAt });
    return value;
  }

  async clear(): Promise<boolean> {
    this.revision++;
    this.memory.clear();
    const prefix = await this.vaultPrefix();
    if (!prefix) return false;
    const count = await this.transaction("readwrite", (store) => {
      store.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      return store.count();
    });
    return count !== undefined;
  }
}
