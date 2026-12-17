import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api, href } from '../lib/api';
import { navigate, type Route } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { TreeResponse } from '../lib/types';
import Sidebar from './Sidebar';
import { BookIcon, BookmarkIcon, CloseIcon, MenuIcon, MoonIcon, SearchIcon, SparklesIcon, SunIcon, SystemIcon } from './Icons';
import { applyTheme, storedTheme, type ThemeChoice } from '../lib/theme';
import { favoritesDb, onFavoritesChanged } from '../lib/favorites';

/**
 * Shell laid out after the Memos sidebar (web/src/components/AppSidebar):
 * 272px rail, 28px rows with 6px radius, one search pill at the end of the nav row,
 * a rule, a scrolling section list, and an account-style row pinned at the bottom.
 */
export default function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const site = useSite();
  const { openSearch, openAsk, openFavorites, navOpen, setNavOpen } = useApp();
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [count, setCount] = useState(0);
  const [theme, setTheme] = useState<ThemeChoice>(() => storedTheme());

  useEffect(() => {
    let alive = true;
    api
      .tree()
      .then((data) => {
        if (alive) setTree(data);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void favoritesDb
        .count()
        .then((n) => alive && setCount(n))
        .catch(() => alive && setCount(0));
    };
    refresh();
    const off = onFavoritesChanged(refresh);
    return () => {
      alive = false;
      off();
    };
  }, []);

  const cycleTheme = () => {
    const order: ThemeChoice[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? 'system';
    setTheme(next);
    applyTheme(next);
    localStorage.setItem('kh.theme', next);
  };
  const ThemeIcon = theme === 'light' ? SunIcon : theme === 'dark' ? MoonIcon : SystemIcon;
  const currentPath = route.name === 'doc' ? route.path : null;
  const goHome = () => {
    navigate('');
    setNavOpen(false);
  };

  return (
    <div className="shell">
      <aside className={`side${navOpen ? ' open' : ''}`} aria-label="导航">
        <div className="side-head">
          <a
            className="side-brand"
            href={href('')}
            onClick={(event) => {
              event.preventDefault();
              goHome();
            }}
          >
            {site.app.branding.logo ? <img src={site.app.branding.logo} alt="" className="side-logo" /> : <span className="side-mark" aria-hidden="true" />}
            <span className="side-name">{site.space.name || site.app.name}</span>
          </a>
          <button type="button" className="icon-btn side-close" aria-label="关闭目录" onClick={() => setNavOpen(false)}>
            <CloseIcon />
          </button>
        </div>

        <nav className="side-nav" aria-label="主导航">
          <button type="button" className={`nav-pill${route.name === 'home' ? ' current' : ''}`} onClick={goHome}>
            <BookIcon />
            <span>首页</span>
          </button>
        </nav>

        <div className="side-divider" />

        <div className="side-scroll">
          <Sidebar tree={tree?.tree ?? []} currentPath={currentPath} defaultExpanded={site.ui.navDefaultExpanded} onNavigate={() => setNavOpen(false)} />

          <div className="side-account">
            <span className="account-avatar" aria-hidden="true">
              {(site.space.name || site.app.name).slice(0, 1)}
            </span>
            <span className="account-name">{tree?.docs.length ?? site.stats?.docs ?? 0} 篇文档</span>
          </div>
        </div>
      </aside>

      {navOpen && <button type="button" className="side-backdrop" aria-label="关闭目录" onClick={() => setNavOpen(false)} />}

      <div className="shell-main">
        <header className="topbar">
          <button type="button" className="icon-btn topbar-menu" aria-label="打开目录" onClick={() => setNavOpen(true)}>
            <MenuIcon />
          </button>
          <a
            className="topbar-brand"
            href={href('')}
            onClick={(event) => {
              event.preventDefault();
              goHome();
            }}
          >
            <span className="side-mark" aria-hidden="true" />
            {site.space.name || site.app.name}
          </a>
          <div className="topbar-actions">
            {site.features.search && (
              <button type="button" className="icon-btn topbar-search" aria-label="搜索（Ctrl/⌘ K）" title="搜索" onClick={() => openSearch()}>
                <SearchIcon />
              </button>
            )}
            {site.features.agent && (
              <button type="button" className="icon-btn" aria-label="向知识库提问（Ctrl/⌘ J）" title="向知识库提问" onClick={() => openAsk()}>
                <SparklesIcon />
              </button>
            )}
            {site.features.favorites && (
              <button type="button" className="icon-btn" aria-label="我的收藏" title="我的收藏" onClick={openFavorites}>
                <BookmarkIcon />
                {count > 0 && <span className="badge">{count > 99 ? '99+' : count}</span>}
              </button>
            )}
            {site.app.theme.allowSwitch && (
              <button type="button" className="icon-btn topbar-theme" aria-label="切换主题" title="切换主题" onClick={cycleTheme}>
                <ThemeIcon />
              </button>
            )}
          </div>
        </header>

        <main className="content">{children}</main>

        {site.app.footer.enabled && (
          <footer className="page-foot">
            <span>{site.app.footer.text || site.app.name}</span>
            {site.app.footer.copyright && <span>· {site.app.footer.copyright}</span>}
            {site.status?.version && <span>v{site.status.version}</span>}
          </footer>
        )}
      </div>
    </div>
  );
}
