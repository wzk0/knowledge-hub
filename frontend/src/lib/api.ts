/**
 * API client. The base path/prefix is injected by the backend into index.html
 * (window.__KH__) so the SPA works behind a reverse-proxy sub-path; in Vite dev
 * the fallback points at the proxied /api/v1.
 */
import type { AskProgress, AskResult, DocResponse, RecentDoc, SearchResponse, SiteConfig, SpaceInfo, Topic, TopicsResponse, TreeResponse } from './types';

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

/** Convert an app path (`d/README.md`) into a browser href. */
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

async function ask(question: string, signal: AbortSignal, onProgress: (event: AskProgress) => void): Promise<AskResult> {
  const res = await fetch(apiBase() + '/agent/ask', {
    method: 'POST', signal, body: JSON.stringify({ question }),
    headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, 'ASK_FAILED', body?.error?.message ?? '提问失败');
  }
  if (!res.headers.get('Content-Type')?.includes('application/x-ndjson')) return res.json();
  const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (buffer + value).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === 'progress') onProgress(event.progress);
      if (event.type === 'result') return event.result;
    }
  }
  throw new ApiError(502, 'INTERRUPTED', '回答传输中断，请重试');
}

export const api = {
  site: () => request<SiteConfig>('/site'),
  space: () => request<{ space: SpaceInfo }>('/space'),
  tree: () => request<TreeResponse>('/tree'),
  doc: (path: string) => request<DocResponse>(`/docs/${encodePath(path)}`),
  recent: (limit = 8) => request<{ recent: RecentDoc[] }>(`/recent?limit=${limit}`),
  topics: (topic?: Topic) => request<TopicsResponse>(topic ? `/tags?${topic.kind}=${encodeURIComponent(topic.name)}` : '/tags'),
  search: (q: string, opts: { limit?: number; offset?: number; sort?: string } = {}) => {
    const params = new URLSearchParams({ q });
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.offset) params.set('offset', String(opts.offset));
    if (opts.sort) params.set('sort', opts.sort);
    return request<SearchResponse>(`/search?${params.toString()}`);
  },
  ask,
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

export function docHref(path: string, anchor?: string | null): string {
  return href(`d/${encodePath(path)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`);
}

/** URL of an attachment (images/PDF/zip) inside the knowledge space. */
export function assetHref(path: string): string {
  return `${apiBase()}/attachments/${encodePath(path)}`;
}
