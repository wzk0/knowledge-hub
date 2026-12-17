import { useEffect, useState } from 'react';
import { api, docHref, href } from '../lib/api';
import { navigate } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { RecentDoc, SpaceSummary, TagCount } from '../lib/types';
import { ArrowRight, BookIcon, ClockIcon, SearchIcon } from '../components/Icons';

export default function Home() {
  const site = useSite();
  const { openSearch } = useApp();
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const [recent, setRecent] = useState<RecentDoc[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [spaceList, recentList] = await Promise.all([
          api.spaces(),
          site.app.home.show_recent ? api.recent(site.app.home.recent_limit) : Promise.resolve({ recent: [] }),
        ]);
        const tagList = site.features.tags ? await api.tags().catch(() => ({ tags: [] })) : { tags: [] };
        if (!alive) return;
        setSpaces(spaceList.spaces);
        setRecent(recentList.recent);
        setTags(tagList.tags);
      } catch (err) {
        if (alive) setError((err as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [site.app.home.recent_limit, site.app.home.show_recent, site.features.tags]);

  const docs = spaces.reduce((n, s) => n + s.docs, 0);

  return (
    <div className="home">
      <section className="hero">
        {site.app.home.show_welcome && (site.app.welcome || site.app.intro) && (
          <>
            <h1 className="hero-title">{site.app.welcome || site.app.title}</h1>
            {site.app.intro && <p className="hero-intro">{site.app.intro}</p>}
          </>
        )}
        {site.features.search && (
          <button type="button" className="hero-search" onClick={openSearch}>
            <SearchIcon />
            <span>在所有知识空间中搜索…</span>
            <kbd>Ctrl K</kbd>
          </button>
        )}
        {site.app.home.show_statistics && (
          <div className="hero-stats">
            <span>
              <strong>{spaces.length}</strong> 个知识空间
            </span>
            <span className="dot" aria-hidden="true" />
            <span>
              <strong>{docs}</strong> 篇文档
            </span>
            {site.features.smartSearch && (
              <>
                <span className="dot" aria-hidden="true" />
                <span className="agent-status">
                  <span className={`status-dot${site.status?.agent?.available ? ' on' : ''}`} aria-hidden="true" />
                  智能检索{site.status?.agent?.available ? '可用' : '未启用'}
                </span>
              </>
            )}
          </div>
        )}
      </section>

      {error && <div className="notice error">{error}</div>}

      {site.app.home.show_spaces && (
        <section className="home-section">
          <div className="section-head">
            <h2>知识空间</h2>
          </div>
          <div className="space-grid">
            {spaces.map((space) => (
              <a
                key={space.id}
                className="space-card"
                href={href(`s/${space.id}`)}
                onClick={(event) => {
                  event.preventDefault();
                  navigate(`s/${space.id}`);
                }}
              >
                <div className="space-card-icon" aria-hidden="true">
                  <BookIcon />
                </div>
                <div className="space-card-body">
                  <h3>{space.name}</h3>
                  <p>{space.description || '尚未填写简介'}</p>
                  <div className="space-card-meta">
                    <span>{space.docs} 篇</span>
                    {space.updatedAt && (
                      <span>
                        <ClockIcon /> {relativeDate(space.updatedAt)}
                      </span>
                    )}
                    {space.git.enabled && <span className="pill">Git 同步</span>}
                  </div>
                </div>
                <ArrowRight className="space-card-arrow" />
              </a>
            ))}
          </div>
        </section>
      )}

      {site.app.home.show_recent && recent.length > 0 && (
        <section className="home-section">
          <div className="section-head">
            <h2>最近更新</h2>
            <span className="muted">按文件更新时间排序</span>
          </div>
          <ul className="recent-list">
            {recent.map((doc) => (
              <li key={`${doc.spaceId}:${doc.path}`}>
                <a
                  href={docHref(doc.spaceId, doc.path)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(`s/${doc.spaceId}/${doc.path}`);
                  }}
                >
                  <div className="recent-main">
                    <span className="recent-title">{doc.title}</span>
                    {doc.description && <span className="recent-desc">{doc.description}</span>}
                  </div>
                  <div className="recent-meta">
                    <span className="space-tag">{doc.spaceName}</span>
                    <span className="muted">{relativeDate(doc.updatedAt)}</span>
                  </div>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {tags.length > 0 && (
        <section className="home-section">
          <div className="section-head">
            <h2>标签</h2>
          </div>
          <div className="tag-cloud">
            {tags.slice(0, 40).map((tag) => (
              <button
                key={tag.tag}
                type="button"
                className="tag-chip"
                onClick={() => {
                  openSearch();
                  window.dispatchEvent(new CustomEvent('kh:search-prefill', { detail: tag.tag }));
                }}
              >
                {tag.tag}
                <span className="tag-count">{tag.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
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
