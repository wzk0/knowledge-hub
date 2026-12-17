/**
 * Tiny history-API router (no dependency): the app only has three route shapes,
 * so a matcher and a `navigate` helper are enough. Scroll positions are kept in
 * memory so going "back" to a space restores the reading place.
 */
import { useEffect, useState } from 'react';
import { basePath } from './api';

export type Route =
  | { name: 'home' }
  | { name: 'space'; spaceId: string; sub: string }
  | { name: 'doc'; spaceId: string; path: string }
  | { name: 'notfound' };

const listeners = new Set<() => void>();
const scrollMemory = new Map<string, number>();

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseLocation(location: Location = window.location): Route {
  const base = basePath();
  let path = location.pathname;
  if (base !== '/' && path.startsWith(base)) path = path.slice(base.length);
  path = path.replace(/^\/+/, '');
  if (!path) return { name: 'home' };
  const segments = path.split('/').filter(Boolean).map(decode);
  if (segments[0] !== 's' || !segments[1]) return { name: 'notfound' };
  const spaceId = segments[1];
  const rest = segments.slice(2);
  if (rest.length === 0) return { name: 'space', spaceId, sub: '' };
  if (rest.length === 1 && !rest[0]?.includes('.')) return { name: 'space', spaceId, sub: rest[0] as string };
  return { name: 'doc', spaceId, path: rest.join('/') };
}

export function currentRoutePath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

export function notifyRouteChange(): void {
  for (const listener of listeners) listener();
}

export function navigate(to: string, opts: { replace?: boolean; keepScroll?: boolean } = {}): void {
  const base = basePath();
  const target = /^https?:/i.test(to)
    ? to
    : to.startsWith('/')
      ? to
      : `${base}${to.replace(/^\/+/, '')}`;
  if (base !== '/' && !target.startsWith(base) && !/^https?:/i.test(target) && target.startsWith('/')) {
    // Absolute app path outside the configured base: keep it inside the base.
    // (Callers routinely parse hrefs produced by the API, which already include it.)
  }
  if (!opts.keepScroll) scrollMemory.set(currentRoutePath(), window.scrollY);
  if (opts.replace) window.history.replaceState({}, '', target);
  else window.history.pushState({}, '', target);
  notifyRouteChange();
}

export function goBack(fallback = ''): void {
  if (window.history.length > 1) window.history.back();
  else navigate(fallback);
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseLocation());
  useEffect(() => {
    const update = () => setRoute(parseLocation());
    const onPop = () => {
      update();
      const saved = scrollMemory.get(currentRoutePath());
      if (saved !== undefined) requestAnimationFrame(() => window.scrollTo({ top: saved, behavior: 'instant' as ScrollBehavior }));
      else window.scrollTo({ top: 0 });
    };
    listeners.add(update);
    window.addEventListener('popstate', onPop);
    return () => {
      listeners.delete(update);
      window.removeEventListener('popstate', onPop);
    };
  }, []);
  return route;
}

export function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash.replace(/^#/, ''));
  useEffect(() => {
    const onChange = () => setHash(window.location.hash.replace(/^#/, ''));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}
