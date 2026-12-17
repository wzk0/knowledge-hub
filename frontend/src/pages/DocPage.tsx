import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, href } from '../lib/api';
import { navigate } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { DocResponse } from '../lib/types';
import Toc from '../components/Toc';
import SelectionPopover from '../components/SelectionPopover';
import { applyPendingJump, enhanceArticle, navigateFromHref } from '../lib/docEnhance';
import { ArrowLeft, ArrowRight, AlertIcon, ClockIcon, ExternalIcon } from '../components/Icons';
import { relativeDate } from './Home';
import { recordVisit } from '../lib/recent';

interface Props {
  spaceId: string;
  path: string;
  spaceName: string;
}

export default function DocPage({ spaceId, path, spaceName }: Props) {
  const site = useSite();
  const { toast } = useApp();
  const [data, setData] = useState<DocResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const articleRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void api
      .doc(spaceId, path)
      .then((doc) => {
        if (!alive) return;
        setData(doc);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof ApiError ? err.message : '文档加载失败');
        setData(null);
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [spaceId, path]);

  // Post-process the rendered article and restore the reading position.
  useEffect(() => {
    const body = bodyRef.current;
    if (!data || !body) return;
    const cleanup = enhanceArticle(body, {
      mermaid: site.markdown.mermaid,
      onInternalLink: (target) => navigateFromHref(target),
    });
    void applyPendingJump(body).then((notice) => {
      if (notice) toast(notice.message, notice.kind);
    });
    return cleanup;
  }, [data, site.markdown.mermaid, toast]);

  // Same-document jumps (re-clicking a favorite or a search hit): re-use the
  // rendered article instead of remounting it.
  useEffect(() => {
    const handler = () => {
      const body = bodyRef.current;
      if (!body) return;
      void applyPendingJump(body).then((notice) => {
        if (notice) toast(notice.message, notice.kind);
      });
    };
    window.addEventListener('kh:jump', handler);
    return () => window.removeEventListener('kh:jump', handler);
  }, [toast]);

  useEffect(() => {
    if (!data) return;
    document.title = `${data.doc.title} · ${site.app.title}`;
    recordVisit({ spaceId, spaceName, path: data.doc.path, title: data.doc.title });
  }, [data, site.app.title, spaceId, spaceName]);

  const breadcrumbClick = useCallback((target: string) => {
    navigate(target);
  }, []);

  if (loading) {
    return (
      <div className="doc-layout">
        <article className="doc">
          <div className="skeleton-title" />
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </article>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="doc-layout">
        <article className="doc">
          <div className="notice error">
            <AlertIcon />
            <div>
              <strong>无法打开这篇文档</strong>
              <p>{error ?? '文档不存在'}</p>
            </div>
          </div>
          <p>
            <a
              href={href(`s/${spaceId}`)}
              onClick={(event) => {
                event.preventDefault();
                navigate(`s/${spaceId}`);
              }}
            >
              返回 {spaceName} 首页
            </a>
          </p>
        </article>
      </div>
    );
  }

  const doc = data.doc;
  const hasOwnTitle = /<h1[\s>]/i.test(doc.html);
  const showToc = site.ui.showToc && doc.toc.length > 1;

  return (
    <div className={`doc-layout${showToc ? ' with-toc' : ''}`}>
      <article className="doc" ref={articleRef}>
        {site.ui.showBreadcrumbs && data.breadcrumbs.length > 1 && (
          <nav className="breadcrumbs" aria-label="位置">
            {data.breadcrumbs.map((crumb, index) => {
              const last = index === data.breadcrumbs.length - 1;
              return (
                <span key={`${crumb.path}-${index}`} className="crumb">
                  {last ? (
                    <span className="current">{crumb.name}</span>
                  ) : (
                    <a
                      href={href(crumb.path)}
                      onClick={(event) => {
                        event.preventDefault();
                        breadcrumbClick(crumb.path);
                      }}
                    >
                      {crumb.name}
                    </a>
                  )}
                  {!last && <span className="crumb-sep" aria-hidden="true">/</span>}
                </span>
              );
            })}
          </nav>
        )}

        {doc.warnings.length > 0 && (
          <div className="notice warn">
            <AlertIcon />
            <div>
              <strong>文档存在解析提示</strong>
              <ul>
                {doc.warnings.slice(0, 5).map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        <header className={`doc-header${hasOwnTitle ? ' no-title' : ''}`}>
          {!hasOwnTitle && <h1 className="doc-title">{doc.title}</h1>}
          {doc.description && <p className="doc-description">{doc.description}</p>}
          <div className="doc-meta">
            {site.ui.showTags && doc.tags.length > 0 && (
              <div className="doc-tags">
                {doc.tags.map((tag) => (
                  <span key={tag} className="tag">
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {site.ui.showUpdatedAt && (
              <span className="doc-updated" title={new Date(doc.updatedAt).toLocaleString('zh-CN')}>
                <ClockIcon /> 更新于 {relativeDate(doc.updatedAt)}
              </span>
            )}
            {doc.source.git && <span className="pill">Git 同步</span>}
            {doc.draft && <span className="pill warn">草稿</span>}
          </div>
        </header>

        <div
          className={`doc-body${site.ui.codeWrap ? ' code-wrap' : ''}`}
          ref={bodyRef}
          data-selectable
          dangerouslySetInnerHTML={{ __html: doc.html }}
        />

        <footer className="doc-footer">
          {site.ui.showPrevNext && (data.prev || data.next) && (
            <nav className="prev-next" aria-label="文档导航">
              {data.prev ? (
                <a
                  className="prev-next-item prev"
                  href={href(`s/${spaceId}/${data.prev.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(`s/${spaceId}/${data.prev?.path}`);
                  }}
                >
                  <span className="label">
                    <ArrowLeft /> 上一篇
                  </span>
                  <span className="title">{data.prev.title}</span>
                </a>
              ) : (
                <span />
              )}
              {data.next && (
                <a
                  className="prev-next-item next"
                  href={href(`s/${spaceId}/${data.next.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(`s/${spaceId}/${data.next?.path}`);
                  }}
                >
                  <span className="label">
                    下一篇 <ArrowRight />
                  </span>
                  <span className="title">{data.next.title}</span>
                </a>
              )}
            </nav>
          )}

          {site.ui.showRelated && data.related.length > 0 && (
            <section className="related">
              <h2>相关文档</h2>
              <ul>
                {data.related.map((item) => (
                  <li key={item.path}>
                    <a
                      href={href(`s/${spaceId}/${item.path.split('/').map(encodeURIComponent).join('/')}`)}
                      onClick={(event) => {
                        event.preventDefault();
                        navigate(`s/${spaceId}/${item.path}`);
                      }}
                    >
                      <span className="related-title">{item.title}</span>
                      {item.description && <span className="related-desc">{item.description}</span>}
                      <span className="related-reason">{item.reason}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {site.ui.showSource && (
            <p className="doc-source">
              <span>{doc.path}</span>
              <a href={`${window.__KH__?.basePath ?? '/'}api/v1/spaces/${encodeURIComponent(spaceId)}/raw/${doc.path.split('/').map(encodeURIComponent).join('/')}`} target="_blank" rel="noreferrer">
                查看 Markdown 原文 <ExternalIcon />
              </a>
            </p>
          )}
        </footer>
      </article>

      {showToc && <Toc entries={doc.toc} depth={site.ui.tocDepth} smoothScroll={site.ui.smoothScroll} />}

      {site.features.favorites && site.ui.showFavorites && (
        <SelectionPopover containerRef={bodyRef} space={{ id: spaceId, name: spaceName }} doc={{ path: doc.path, title: doc.title }} />
      )}
      <button
        type="button"
        className="to-top"
        aria-label="回到顶部"
        onClick={() => window.scrollTo({ top: 0, behavior: site.ui.smoothScroll ? 'smooth' : 'auto' })}
      >
        ↑
      </button>
    </div>
  );
}
