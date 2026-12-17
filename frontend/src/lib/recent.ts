/** Recently visited documents (localStorage only, never sent to the server). */
export interface RecentVisit {
  spaceId: string;
  spaceName: string;
  path: string;
  title: string;
  at: number;
}

const KEY = 'kh.recent';
const LIMIT = 12;

export function loadRecent(): RecentVisit[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is RecentVisit => Boolean(item) && typeof (item as RecentVisit).path === 'string');
  } catch {
    return [];
  }
}

export function recordVisit(visit: Omit<RecentVisit, 'at'>): void {
  const list = loadRecent().filter((item) => !(item.spaceId === visit.spaceId && item.path === visit.path));
  list.unshift({ ...visit, at: Date.now() });
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, LIMIT)));
}
