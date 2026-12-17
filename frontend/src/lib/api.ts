/**
 * API client. The base path/prefix is injected by the backend into index.html
 * (window.__KH__) so the SPA works behind a reverse-proxy sub-path; in Vite dev
 * the fallback points at the proxied /api/v1.
 */
import type { AskResult, DocResponse, RecentDoc, SearchResponse, SiteConfig, SpaceSummary, TagCount, TreeResponse } from './types';

declare global {
  interface Window {
    __KH__?: { basePath: string; apiPrefix: string };
    __KH_JUMP__?: {
      pid?: string | null;
      anchor?: string | null;
      query?: string;
      favorite?: { quote: string; prefix: string; suffix: string; paragraphId: string | null; anchor: string | null };
    };
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function basePath(): string {
  const raw = window.__KH__?.basePath ?? '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export function apiBase(): string {
  const prefix = window.__KH__?.apiPrefix ?? '/api/v1';
  const base = basePath();
  return `${base}${prefix.replace(/^\/+/, '')}`;
}

/** Convert an app path (`s/ghis/doc.md`) into a browser href. */
export function href(appPath: string): string {
  const clean = appPath.replace(/^\/+/, '');
  return `${basePath()}${clean}`;
}

async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const url = path.startsWith('http') ? path : `${apiBase()}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  if (res.status === 304) {
    if (retried) throw new ApiError(304, 'NOT_MODIFIED', '内容未变化');
    return request<T>(path, { ...init, cache: 'reload' }, true);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  site: () => request<SiteConfig>('/site'),
  spaces: () => request<{ spaces: SpaceSummary[] }>('/spaces'),
  tree: (spaceId: string) => request<TreeResponse>(`/spaces/${encodeURIComponent(spaceId)}/tree`),
  doc: (spaceId: string, path: string) => request<DocResponse>(`/spaces/${encodeURIComponent(spaceId)}/docs/${encodePath(path)}`),
  recent: (limit = 8) => request<{ recent: RecentDoc[] }>(`/recent?limit=${limit}`),
  spaceRecent: (spaceId: string, limit = 6) => request<{ recent: RecentDoc[] }>(`/spaces/${encodeURIComponent(spaceId)}/recent?limit=${limit}`),
  tags: (spaceId?: string) => request<{ tags: TagCount[] }>(`/tags${spaceId ? `?space=${encodeURIComponent(spaceId)}` : ''}`),
  search: (q: string, opts: { space?: string; limit?: number; offset?: number; sort?: string } = {}) => {
    const params = new URLSearchParams({ q });
    if (opts.space) params.set('space', opts.space);
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.offset) params.set('offset', String(opts.offset));
    if (opts.sort) params.set('sort', opts.sort);
    return request<SearchResponse>(`/search?${params.toString()}`);
  },
  ask: (question: string, space?: string, signal?: AbortSignal) =>
    request<AskResult>('/agent/ask', { method: 'POST', body: JSON.stringify({ question, space }), signal }),
  agentHealth: () => request<{ enabled: boolean; available: boolean; provider: string; version: string | null; reason: string | null }>('/agent/health'),
  status: () => request<Record<string, unknown>>('/status'),
};

export function encodePath(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function docHref(spaceId: string, path: string, anchor?: string | null): string {
  return href(`s/${spaceId}/${encodePath(path)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`);
}
