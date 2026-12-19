import ClearInput from '../components/ClearInput';
import { Button } from '@usememos/ui';
import { MEMO_CARD_BASE_CLASSES } from '../memos/constants';
import DocCards from '../components/DocCards';
import { TopicLink } from '../components/TopicLinks';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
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
        const tagList = site.features.tags ? await api.topics().catch(() => ({ tags: [] })) : { tags: [] };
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
          <DocCards docs={recent} />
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
              <TopicLink key={tag.tag} kind="tag" name={tag.tag} className="tag-chip">
                #{tag.tag}
                <span className="tag-count">{tag.count}</span>
              </TopicLink>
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
