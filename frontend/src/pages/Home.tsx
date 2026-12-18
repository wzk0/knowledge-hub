import ClearInput from '../components/ClearInput';
import { Button, Badge } from '@usememos/ui';
import { MEMO_CARD_BASE_CLASSES, MEMO_TIME_CONTROL_CLASSES } from '../memos/constants';
import { Folder, Library } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, href } from '../lib/api';
import { navigate } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { RecentDoc, TagCount, TreeResponse } from '../lib/types';
import { SearchIcon, SparklesIcon } from '../components/Icons';

export default function Home() {
  const site = useSite();
  const { openSearch, openAsk } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<RecentDoc[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [recentList, treeData] = await Promise.all([
          site.app.home.show_recent ? api.recent(site.app.home.recent_limit) : Promise.resolve({ recent: [] }),
          api.tree(),
        ]);
        const tagList = site.features.tags ? await api.tags().catch(() => ({ tags: [] })) : { tags: [] };
        if (!alive) return;
        setRecent(recentList.recent);
        setTree(treeData);
        setTags(tagList.tags);
      } catch (err) {
        if (alive) setError((err as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [site.app.home.recent_limit, site.app.home.show_recent, site.features.tags]);

  const docs = tree?.docs.length ?? site.stats?.docs ?? 0;
  const dirs = (tree?.tree ?? []).filter((node) => node.type === 'dir');
  const openDoc = (path: string) => navigate(`d/${path.split('/').map(encodeURIComponent).join('/')}`);

  return (
    <div className="page">
      {site.app.home.show_welcome && (
        <header className="mb-4 flex flex-col gap-1">
          <h1 className="mu-heading">{site.space.name || site.app.title}</h1>
          <p className="mu-caption text-mu-text-secondary">{site.space.description || site.app.intro}</p>
        </header>
      )}
      {error && <div className="notice error">{error}</div>}
      {(site.features.search || site.features.agent) && (
        <form className={`${MEMO_CARD_BASE_CLASSES} composer`} onSubmit={(event) => {
          event.preventDefault();
          (site.features.search ? openSearch : openAsk)(query.trim());
        }}>
          <div className="text-field">
            <input ref={input} aria-label="查询知识库" value={query} onChange={event => setQuery(event.target.value)}
              placeholder={site.features.search ? '搜索标题、正文或标签…' : '向知识库提问…'} />
            {query && <ClearInput label="清除查询内容" onClear={() => {
              setQuery('');
              input.current?.focus();
            }} />}
          </div>
          <div className="flex w-full items-center gap-2">
            {site.ui.showStatistics && <span className="mu-caption text-mu-text-secondary">{docs} 篇文档</span>}
            <span className="grow" />
            {site.features.agent && <Button type={site.features.search ? 'button' : 'submit'} variant="ghost" icon={<SparklesIcon />}
              onClick={site.features.search ? () => openAsk(query.trim()) : undefined}>提问</Button>}
            {site.features.search && <Button type="submit" variant="primary" icon={<SearchIcon />}>搜索</Button>}
          </div>
        </form>
      )}

      {site.app.home.show_recent && recent.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>最近更新</h2>
            <span className="muted small">{recent.length} 篇</span>
          </div>
          <div className="memo-list">
            {recent.map((doc) => {
              const parent = doc.path.includes('/') ? doc.path.split('/')[0] ?? '' : '';
              const label = parent ? parent.replace(/^\d+[\s._-]+/, '') : site.space.name || site.app.name;
              return (
                <a
                  key={doc.path}
                  className={`${MEMO_CARD_BASE_CLASSES} memo-card`}
                  href={href(`d/${doc.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    openDoc(doc.path);
                  }}
                >
                  <div className="flex w-full items-center gap-2 mu-caption text-mu-text-secondary">
                    <span className="memo-avatar">{parent ? <Folder size={15} /> : <Library size={15} />}</span>
                    <span className="truncate mu-label-sm">{label}</span>
                    <span className={MEMO_TIME_CONTROL_CLASSES}>{relativeDate(doc.updatedAt)}</span>
                  </div>
                  <h3 className="mu-heading">{doc.title}</h3>
                  {doc.description && <p className="mu-body text-mu-text-secondary">{doc.description}</p>}
                  {doc.tags.length > 0 && (
                    <div className="memo-tags">
                      {doc.tags.slice(0, 4).map((tag) => (
                        <Badge key={tag}>#{tag}</Badge>
                      ))}
                    </div>
                  )}
                </a>
              );
            })}
          </div>
        </section>
      )}

      {dirs.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>目录</h2>
          </div>
          <div className="dir-chips">
            {dirs.map((dir) => (
              <button key={dir.path} type="button" className="dir-chip" onClick={() => openDoc(firstDocPath(dir) ?? dir.path)}>
                <span className="dir-chip-name">{dir.title}</span>
                <span className="dir-chip-count">{dir.childCount ?? 0}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {tags.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>标签</h2>
          </div>
          <div className="tag-cloud">
            {tags.slice(0, 32).map((tag) => (
              <button key={tag.tag} type="button" className="tag-chip" onClick={() => openSearch(tag.tag)}>
                #{tag.tag}
                <span className="tag-count">{tag.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {tree && docs === 0 && !error && (
        <div className="notice info">
          这个知识库还没有内容。把 Markdown 文件放进服务器配置的内容目录即可（前端不提供编辑入口）。
        </div>
      )}
    </div>
  );
}

function firstDocPath(node: import('../lib/types').TreeNode): string | null {
  if (node.type === 'doc') return node.path;
  for (const child of node.children ?? []) {
    const found = firstDocPath(child);
    if (found) return found;
  }
  return null;
}

export function relativeDate(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const diff = Date.now() - time;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return new Date(time).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}
