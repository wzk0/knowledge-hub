/**
 * Favorites storage. IndexedDB only — nothing here ever talks to the server:
 * favorites are personal, local, and excluded from backups by design.
 */
import type { Favorite, FavoritesExport } from './types';

const DB_NAME = 'knowledge-hub';
const DB_VERSION = 1;
const STORE = 'favorites';

let dbPromise: Promise<IDBDatabase> | null = null;

export class StorageUnavailableError extends Error {
  constructor() {
    super('浏览器本地存储不可用（可能是隐私模式或禁用了 IndexedDB），收藏功能暂不可用。');
    this.name = 'StorageUnavailableError';
  }
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new StorageUnavailableError());
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('byCreatedAt', 'createdAt');
        store.createIndex('bySpace', 'spaceId');
        store.createIndex('byFingerprint', 'fingerprint', { unique: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new StorageUnavailableError());
    request.onblocked = () => reject(new StorageUnavailableError());
  }).catch((err: unknown): Promise<IDBDatabase> => {
    dbPromise = null;
    throw err;
  });
  dbPromise = promise;
  return promise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const store = transaction.objectStore(STORE);
        let result: T;
        let request: IDBRequest<T> | void;
        try {
          request = fn(store);
        } catch (err) {
          reject(err);
          return;
        }
        transaction.oncomplete = () => resolve(result as T);
        transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB error'));
        transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB aborted'));
        if (request) request.onsuccess = () => (result = request.result);
      }),
  );
}

export const favoritesDb = {
  async all(): Promise<Favorite[]> {
    const list = await tx<Favorite[]>('readonly', (store) => store.getAll());
    return (list ?? []).filter(Boolean);
  },
  async put(favorite: Favorite): Promise<void> {
    await tx('readwrite', (store) => {
      store.put(favorite);
    });
  },
  async putMany(favorites: Favorite[]): Promise<void> {
    await tx('readwrite', (store) => {
      for (const favorite of favorites) store.put(favorite);
    });
  },
  async remove(id: string): Promise<void> {
    await tx('readwrite', (store) => {
      store.delete(id);
    });
  },
  async removeMany(ids: string[]): Promise<void> {
    await tx('readwrite', (store) => {
      for (const id of ids) store.delete(id);
    });
  },
  async clear(): Promise<void> {
    await tx('readwrite', (store) => {
      store.clear();
    });
  },
  async count(): Promise<number> {
    return (await tx<number>('readonly', (store) => store.count())) ?? 0;
  },
};

/* ------------------------------------------------------------------ */
/* operations                                                          */
/* ------------------------------------------------------------------ */

export interface SelectionInput {
  quote: string;
  prefix: string;
  suffix: string;
  spaceId: string;
  spaceName: string;
  docPath: string;
  docTitle: string;
  anchor: string | null;
  paragraphId: string | null;
  note?: string;
}

/** cyrb53 — small non-cryptographic hash, enough for de-duplication. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

export function fingerprintOf(input: Pick<Favorite, 'spaceId' | 'docPath' | 'paragraphId' | 'quote'>): string {
  return hash(`${input.spaceId}\u0000${input.docPath}\u0000${input.paragraphId ?? ''}\u0000${normalize(input.quote)}`);
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function addFavorite(input: SelectionInput): Promise<{ favorite: Favorite; duplicate: boolean }> {
  const quote = normalize(input.quote);
  if (!quote) throw new Error('选中内容为空');
  const base = { ...input, quote, prefix: input.prefix, suffix: input.suffix };
  const fingerprint = fingerprintOf(base);
  const existing = await favoritesDb.all();
  const found = existing.find((f) => f.fingerprint === fingerprint);
  if (found) return { favorite: found, duplicate: true };
  const favorite: Favorite = {
    id: uuid(),
    version: 1,
    quote,
    prefix: base.prefix,
    suffix: base.suffix,
    spaceId: input.spaceId,
    spaceName: input.spaceName,
    docPath: input.docPath,
    docTitle: input.docTitle,
    anchor: input.anchor,
    paragraphId: input.paragraphId,
    createdAt: new Date().toISOString(),
    ...(input.note ? { note: input.note } : {}),
    fingerprint,
  };
  await favoritesDb.put(favorite);
  return { favorite, duplicate: false };
}

export function sortFavorites(list: Favorite[]): Favorite[] {
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function filterFavorites(list: Favorite[], opts: { query?: string; spaceId?: string }): Favorite[] {
  const q = (opts.query ?? '').trim().toLowerCase();
  return list.filter((f) => {
    if (opts.spaceId && f.spaceId !== opts.spaceId) return false;
    if (!q) return true;
    return (
      f.quote.toLowerCase().includes(q) ||
      f.docTitle.toLowerCase().includes(q) ||
      f.docPath.toLowerCase().includes(q) ||
      f.spaceName.toLowerCase().includes(q) ||
      (f.note ?? '').toLowerCase().includes(q)
    );
  });
}

export function buildExport(list: Favorite[]): FavoritesExport {
  return { app: 'knowledge-hub', version: 1, exportedAt: new Date().toISOString(), count: list.length, favorites: list };
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface ImportReport {
  added: number;
  duplicates: number;
  invalid: number;
  errors: string[];
}

const REQUIRED_FIELDS: (keyof Favorite)[] = ['quote', 'docPath', 'docTitle'];

function sanitizeFavorite(raw: unknown): Favorite | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  for (const field of REQUIRED_FIELDS) {
    if (typeof value[field] !== 'string' || String(value[field]).trim() === '') return null;
  }
  const quote = normalize(String(value.quote)).slice(0, 8000);
  const spaceId = typeof value.spaceId === 'string' && value.spaceId ? value.spaceId.slice(0, 64) : 'main';
  const docPath = String(value.docPath).slice(0, 1024);
  const docTitle = String(value.docTitle).slice(0, 300);
  const paragraphId = typeof value.paragraphId === 'string' ? value.paragraphId.slice(0, 128) : null;
  const anchor = typeof value.anchor === 'string' ? value.anchor.slice(0, 300) : null;
  const createdAt = typeof value.createdAt === 'string' && !Number.isNaN(Date.parse(value.createdAt)) ? value.createdAt : new Date().toISOString();
  const fingerprint = typeof value.fingerprint === 'string' ? value.fingerprint : fingerprintOf({ spaceId, docPath, paragraphId, quote });
  const favorite: Favorite = {
    id: typeof value.id === 'string' && value.id ? value.id.slice(0, 128) : uuid(),
    version: 1,
    quote,
    prefix: typeof value.prefix === 'string' ? value.prefix.slice(0, 200) : '',
    suffix: typeof value.suffix === 'string' ? value.suffix.slice(0, 200) : '',
    spaceId,
    spaceName: typeof value.spaceName === 'string' ? value.spaceName.slice(0, 200) : spaceId,
    docPath,
    docTitle,
    anchor,
    paragraphId,
    createdAt,
    ...(typeof value.note === 'string' && value.note ? { note: value.note.slice(0, 2000) } : {}),
    fingerprint,
  };
  return favorite;
}

/**
 * Parse and merge an exported favorites file.
 * The file is validated first; nothing is written when zero valid entries exist.
 */
export async function importFavorites(text: string): Promise<ImportReport> {
  const report: ImportReport = { added: 0, duplicates: 0, invalid: 0, errors: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    report.errors.push('文件不是合法的 JSON');
    return report;
  }
  const payload = parsed as Partial<FavoritesExport> | Favorite[];
  const list: unknown[] = Array.isArray(payload) ? payload : Array.isArray((payload as FavoritesExport).favorites) ? ((payload as FavoritesExport).favorites as unknown[]) : [];
  if (!Array.isArray(list)) {
    report.errors.push('未找到 favorites 数组');
    return report;
  }
  if (!Array.isArray(payload) && (payload as FavoritesExport).version !== undefined && (payload as FavoritesExport).version !== 1) {
    report.errors.push(`不支持的数据版本: ${String((payload as FavoritesExport).version)}`);
    return report;
  }
  const sanitized: Favorite[] = [];
  for (const item of list) {
    const favorite = sanitizeFavorite(item);
    if (!favorite) {
      report.invalid += 1;
      continue;
    }
    sanitized.push(favorite);
  }
  if (sanitized.length === 0) {
    report.errors.push('没有可导入的有效收藏');
    return report;
  }
  const existing = await favoritesDb.all();
  const known = new Set(existing.map((f) => f.fingerprint));
  const knownIds = new Set(existing.map((f) => f.id));
  const toWrite: Favorite[] = [];
  for (const favorite of sanitized) {
    if (known.has(favorite.fingerprint)) {
      report.duplicates += 1;
      continue;
    }
    if (knownIds.has(favorite.id)) favorite.id = uuid();
    known.add(favorite.fingerprint);
    knownIds.add(favorite.id);
    toWrite.push(favorite);
  }
  if (toWrite.length > 0) {
    try {
      await favoritesDb.putMany(toWrite);
      report.added = toWrite.length;
    } catch (err) {
      report.errors.push(`写入失败，已保留原有数据：${(err as Error).message}`);
    }
  }
  return report;
}

/** Cross-component notification (header badge, drawer, popover). */
const FAVORITES_EVENT = 'kh:favorites-changed';

export function notifyFavoritesChanged(): void {
  window.dispatchEvent(new CustomEvent(FAVORITES_EVENT));
}

export function onFavoritesChanged(handler: () => void): () => void {
  window.addEventListener(FAVORITES_EVENT, handler);
  return () => window.removeEventListener(FAVORITES_EVENT, handler);
}
