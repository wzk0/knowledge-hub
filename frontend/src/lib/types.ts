/** Shared API types. Mirrors backend/src/api/routes.ts payloads. */

export interface SiteConfig {
  app: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    language: string;
    timezone: string;
    basePath: string;
    version: string | null;
    welcome: string;
    intro: string;
    theme: { default: 'system' | 'light' | 'dark'; allowSwitch: boolean };
    branding: { logo: string; favicon: string };
    footer: { enabled: boolean; text: string; copyright: string };
    home: { show_recent: boolean; recent_limit: number; show_statistics: boolean; show_welcome: boolean };
    status: { show: boolean; show_version: boolean; show_agent: boolean; show_git_sync: boolean };
  };
  ui: {
    showSearch: boolean;
    showFavorites: boolean;
    showToc: boolean;
    tocDepth: number;
    showBreadcrumbs: boolean;
    showPrevNext: boolean;
    showRelated: boolean;
    relatedLimit: number;
    showUpdatedAt: boolean;
    showTags: boolean;
    showRecentDocuments: boolean;
    showStatistics: boolean;
    smoothScroll: boolean;
    animations: boolean;
    navDefaultExpanded: boolean;
    stripOrderPrefix: boolean;
    mobileNav: 'drawer' | 'bottom';
    contentWidth: string;
    fontFamily: string;
    fontSize: string;
    lineHeight: number;
    codeFont: string;
    codeTheme: string;
    codeWrap: boolean;
    searchShortcut: string;
  };
  markdown: {
    math: boolean;
    mermaid: boolean;
    highlight: boolean;
    lineNumbers: boolean;
    tocDepth: number;
    tocMinDepth: number;
  };
  features: {
    search: boolean;
    agent: boolean;
    smartSearch: boolean;
    qa: boolean;
    gitSync: boolean;
    favorites: boolean;
    tags: boolean;
  };
  space: { name: string; description: string; icon: string; defaultDocument: string; git: boolean };
  status: null | {
    agent: null | { enabled: boolean; available: boolean; version: string | null };
    version: string | null;
  };
  stats: null | { docs: number; bytes: number };
}

export interface SpaceInfo {
  name: string;
  description: string;
  icon: string;
  defaultDocument: string;
  docs: number;
  updatedAt: string | null;
  git: { enabled: boolean; lastSuccess: string | null };
}

export interface TreeNode {
  type: 'dir' | 'doc';
  name: string;
  path: string;
  title: string;
  description?: string;
  tags?: string[];
  updatedAt?: string;
  order?: number;
  children?: TreeNode[];
  childCount?: number;
  hasDiagram?: boolean;
  hasMindmap?: boolean;
}

export interface TreeResponse {
  space: { id: string; name: string; description: string; defaultDocument: string };
  tree: TreeNode[];
  docs: { path: string; title: string; updatedAt: string; draft: boolean }[];
  warnings: string[];
}

export interface TocEntry {
  depth: number;
  id: string;
  text: string;
  pid: string;
}

export interface DocResponse {
  doc: {
    path: string;
    title: string;
    description: string;
    tags: string[];
    category: string;
    updatedAt: string;
    createdAt: string;
    draft: boolean;
    html: string;
    toc: TocEntry[];
    links: { href: string; text: string; internal: boolean; broken: boolean }[];
    frontmatter: Record<string, string | string[]>;
    warnings: string[];
    source: { git: boolean; mtime: string };
  };
  breadcrumbs: { name: string; path: string; type: 'space' | 'dir' | 'doc' }[];
  prev: { path: string; title: string } | null;
  next: { path: string; title: string } | null;
  related: { path: string; title: string; description: string; reason: string }[];
  position: { index: number; total: number };
}

export interface SearchHit {
  spaceId: string;
  spaceName: string;
  path: string;
  url: string;
  title: string;
  description: string;
  tags: string[];
  category: string;
  updatedAt: string;
  score: number;
  matchedFields: string[];
  snippet: string;
  anchor: string | null;
  pid: string | null;
  position: number;
}

export interface SearchResponse {
  query: string;
  terms: string[];
  total: number;
  took: number;
  partial: boolean;
  hits: SearchHit[];
  spaces: { id: string; name: string; count: number }[];
}

export type AskStatus = 'ok' | 'disabled' | 'unavailable' | 'timeout' | 'cancelled' | 'error' | 'busy';

export interface Citation {
  spaceId: string;
  spaceName: string;
  path: string;
  title: string;
  anchor: string | null;
  url: string;
  verified: boolean;
  excerpt: string;
}

export interface ToolStep {
  stage: 'tool';
  round: number;
  tool: 'list' | 'search' | 'metadata' | 'outline' | 'related' | 'read';
  target: string;
  query?: string;
  title?: string;
  count: number;
  offset: number;
  blocked?: boolean;
}

export type AskProgress = ToolStep
  | { stage: 'queued' | 'verifying' }
  | { stage: 'planning'; round: number }
  | { stage: 'generating'; count: number }
  | { stage: 'writing'; characters: number; preview?: string };

export interface AskResult {
  status: AskStatus;
  answer: string | null;
  citations: Citation[];
  usedDocuments: { spaceId: string; path: string; title: string; url: string; score: number }[];
  fallback: SearchResponse | null;
  message: string | null;
  model: string | null;
  took: number;
  cached: boolean;
}

export interface RecentDoc extends TopicDoc {
  spaceId: string;
  spaceName: string;
}

export type Topic = { kind: 'tag' | 'category'; name: string };

export interface TopicsResponse {
  tags: TagCount[];
  categories: { name: string; count: number }[];
  docs: TopicDoc[];
}

export interface TopicDoc {
  category: string;
  path: string;
  title: string;
  description: string;
  updatedAt: string;
  tags: string[];
}

export interface TagCount {
  tag: string;
  count: number;
  spaces: string[];
}

export interface Favorite {
  id: string;
  version: 1;
  quote: string;
  prefix: string;
  suffix: string;
  spaceId: string;
  spaceName: string;
  docPath: string;
  docTitle: string;
  anchor: string | null;
  paragraphId: string | null;
  createdAt: string;
  note?: string;
  /** Stable identity used to avoid duplicates on import. */
  fingerprint: string;
}

export interface FavoritesExport {
  app: 'knowledge-hub';
  version: 1;
  exportedAt: string;
  count: number;
  favorites: Favorite[];
}
