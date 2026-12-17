/** Read-through cache for rendered documents (hover prefetch + instant navigation). */
import { api } from './api';
import type { DocResponse } from './types';

const LIMIT = 30;
const cache = new Map<string, DocResponse>();
/** In-flight prefetches, so repeated hovers do not fire duplicate requests. */
const inflight = new Set<string>();

export function getCachedDoc(path: string): DocResponse | undefined {
  return cache.get(path);
}

export function putCachedDoc(path: string, doc: DocResponse): void {
  if (cache.size >= LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(path, doc);
}

export function prefetchDoc(path: string): void {
  if (cache.has(path) || inflight.has(path)) return;
  inflight.add(path);
  void api
    .doc(path)
    .then((doc) => putCachedDoc(path, doc))
    .catch(() => undefined)
    .finally(() => inflight.delete(path));
}
