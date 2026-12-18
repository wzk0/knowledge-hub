import { Button } from '@usememos/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, href } from '../lib/api';
import { navigate } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { DocResponse } from '../lib/types';
import Toc from '../components/Toc';
import SelectionPopover from '../components/SelectionPopover';
import { applyPendingJump, enhanceArticle, navigateFromHref } from '../lib/docEnhance';
import { ArrowLeft, ArrowRight, AlertIcon, ClockIcon } from '../components/Icons';
import { recordVisit } from '../lib/recent';
import { getCachedDoc, putCachedDoc } from '../lib/docCache';
import { relativeDate } from './Home';

export default function DocPage({ path }: { path: string }) {
  const site = useSite();
  const { toast } = useApp();
  const [data, setData] = useState<DocResponse | null>(() => getCachedDoc(path) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(() => !getCachedDoc(path));
  const loadedPath = useRef<string | null>(getCachedDoc(path) ? path : null);
  const [scrolled, setScrolled] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > window.innerHeight);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  useEffect(() => {
    let alive = true;
    setError(null);
    const cached = getCachedDoc(path);
    if (cached) {
      // Known document: render it immediately, no skeleton flash.
      setData(cached);
      setPending(false);
      loadedPath.current = path;
      window.scrollTo({ top: 0 });
      return () => {
        alive = false;
      };
    }
    // Keep the previous article visible while the next one loads; show a thin
    // progress line instead of replacing the page with a skeleton.
    setPending(true);
    void api
      .doc(path)
      .then((doc) => {
        if (!alive) return;
        putCachedDoc(path, doc);
        setData(doc);
        setPending(false);
        loadedPath.current = path;
        window.scrollTo({ top: 0 });
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof ApiError ? err.message : '文档加载失败');
        setData(null);
        setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [path]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!data || !body) return;
    const cleanup = enhanceArticle(body, {
      mermaid: site.markdown.mermaid,
      onInternalLink: (target) => navigateFromHref(target),
    });
    // The document usually starts with its own H1; keep it in the DOM (anchors
    // and search jumps rely on its id) but hide it, so the title, description
    // and meta row follow the intended reading order.
    const firstHeading = body.firstElementChild;
    if (firstHeading instanceof HTMLHeadingElement && firstHeading.tagName === 'H1') {
      const heading = (firstHeading.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      const title = data.doc.title.replace(/\s+/g, ' ').trim().toLowerCase();
      // Hide only when the body heading is really the same title (possibly with
      // a prefix such as "指南 全文搜索" vs "全文搜索").
      if (heading && (title.includes(heading) || heading.includes(title))) firstHeading.hidden = true;
    }
    void applyPendingJump(body).then((notice) => {
      if (notice) toast(notice.message, notice.kind);
    });
    return cleanup;
  }, [data, site.markdown.mermaid, toast]);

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
    recordVisit({ spaceId: 'main', spaceName: site.space.name, path: data.doc.path, title: data.doc.title });
  }, [data, site.app.title, site.space.name]);

  const breadcrumbClick = useCallback((target: string) => {
    navigate(target);
  }, []);

  if (!data && !error) {
    return (
      <div className="doc-layout">
        <article className="doc-card">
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
        <article className="doc-card">
          <div className="notice error">
            <AlertIcon />
            <div>
              <strong>无法打开这篇文档</strong>
              <p>{error ?? '文档不存在'}</p>
            </div>
          </div>
          <Button variant="neutral" type="button" className="btn ghost" onClick={() => navigate('')}>
            回到首页
          </Button>
        </article>
      </div>
    );
  }

  const doc = data.doc;
  const crumbs = data.breadcrumbs.filter((crumb, index, list) => {
    const normalize = (value: string) => value.replace(/^\d+[\s._-]+/, '').trim();
    const previous = list[index - 1];
    return !previous || normalize(crumb.name) !== normalize(previous.name);
  });
  const showToc = site.ui.showToc && doc.toc.filter(entry => entry.depth >= 2 && entry.depth <= site.ui.tocDepth && entry.text).length > 1;

  const smooth = site.ui.smoothScroll && site.ui.animations && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stale = loadedPath.current !== path;

  return (
    <div className={`doc-layout${showToc ? ' with-toc' : ''}`}>
      {pending && <div className="doc-progress" role="progressbar" aria-label="正在加载文档" />}
      <article key={doc.path} className={`doc-card${stale ? ' doc-card--stale' : ''}`}>
        {site.ui.showBreadcrumbs && crumbs.length > 1 && (
          <nav className="breadcrumbs" aria-label="位置">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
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
                      {crumb.type === 'space' ? '首页' : crumb.name}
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

        <header className="doc-header">
          <h1 className="doc-title">{doc.title}</h1>
          {doc.description && <p className="doc-description">{doc.description}</p>}
          <div className="doc-meta">
            {site.ui.showTags && doc.tags.length > 0 && (
              <div className="doc-tags">
                {doc.tags.map((tag) => (
                  <span key={tag} className="tag">
                    #{tag}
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
                  href={href(`d/${data.prev.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(`d/${data.prev?.path}`);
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
                  href={href(`d/${data.next.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    navigate(`d/${data.next?.path}`);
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
                      href={href(`d/${item.path.split('/').map(encodeURIComponent).join('/')}`)}
                      onClick={(event) => {
                        event.preventDefault();
                        navigate(`d/${item.path}`);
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

        </footer>
      </article>

      {showToc && <Toc entries={doc.toc} depth={site.ui.tocDepth} key={`toc-${doc.path}`} smoothScroll={smooth} />}

      {site.features.favorites && site.ui.showFavorites && (
        <SelectionPopover key={`selection-${doc.path}`} containerRef={bodyRef} space={{ id: 'main', name: site.space.name }} doc={{ path: doc.path, title: doc.title }} />
      )}
      <button
        type="button"
        className="to-top" hidden={!scrolled}
        aria-label="回到顶部"
        onClick={() => window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' })}
      >
        ↑
      </button>
    </div>
  );
}
