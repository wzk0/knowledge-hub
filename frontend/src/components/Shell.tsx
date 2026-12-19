import { Button, Drawer } from '@usememos/ui';
import { useRail } from '../lib/useRail';
import { House, Tags, PanelsTopLeft, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import SidebarResizeHandle from '../memos/SidebarResizeHandle';
import useSidebarWidth from '../memos/useSidebarWidth';
import { sidebarSurfaceVariants } from '../memos/sidebar-layout';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ReactNode } from 'react';
import { api, href } from '../lib/api';
import { navigate, type Route } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { TreeResponse } from '../lib/types';
import Sidebar from './Sidebar';
import { BookmarkIcon, CloseIcon, MenuIcon, MoonIcon, SearchIcon, SparklesIcon, SunIcon } from './Icons';
import { onThemeChange, setTheme } from '../lib/theme';
import { favoritesDb, onFavoritesChanged } from '../lib/favorites';

export default function Shell({ route, children, asking }: { route: Route; children: ReactNode; asking: boolean }) {
  const site = useSite();
  const { openSearch, openAsk, openFavorites, navOpen, setNavOpen } = useApp();
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [count, setCount] = useState(0);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => onThemeChange((_, resolved) => setDark(resolved === 'dark')), []);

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

  const themeLabel = dark ? '切换到浅色模式' : '切换到暗色模式';
  const currentPath = route.name === 'doc' ? route.path : null;
  const goHome = () => {
    navigate('');
    setNavOpen(false);
  };

  const { collapsed, toggle } = useRail('left');
  const shell = useRef<HTMLDivElement>(null);
  const { width, minWidth, maxWidth, setWidth } = useSidebarWidth();
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    const change = () => { setMobile(media.matches); setNavOpen(false); };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [setNavOpen]);

  const brand = (
    <a className={sidebarSurfaceVariants({ role: mobile ? 'mobileBrand' : 'headerBrand' })}
      href={href('')} onClick={(event) => { event.preventDefault(); goHome(); }}>
      {site.app.branding.logo ? <img src={site.app.branding.logo} alt="" height={20} /> : <PanelsTopLeft size={20} />}
      <span className="truncate mu-label">{site.space.name || site.app.name}</span>
    </a>
  );
  const actions = (
    <nav
      className="topbar-actions ms-auto flex items-center gap-1"
      aria-label="快捷操作"
      onKeyUp={event => {
        if (event.key === 'Tab') event.currentTarget.setAttribute('data-tabbing', '');
      }}
      onBlurCapture={event => event.currentTarget.removeAttribute('data-tabbing')}
      onPointerDownCapture={event => event.currentTarget.removeAttribute('data-tabbing')}
    >
      <Button variant="ghost" icon={<House />} aria-label="首页" title="首页" aria-current={route.name === 'home' ? 'page' : undefined} onClick={goHome} />
      {site.features.search && <Button variant="ghost" icon={<SearchIcon />} aria-label="搜索" title="搜索" onClick={() => openSearch()} />}
      {site.features.agent && <Button variant="ghost" className="agent-trigger" data-running={asking} icon={
        asking ? (
          <SparklesIcon stroke="url(#agent-spectrum)" strokeWidth={2.35}>
            <defs>
              <linearGradient id="agent-spectrum" gradientUnits="userSpaceOnUse" x1="3" y1="8" x2="21" y2="16">
                <stop stopColor="var(--star-blue)" />
                <stop offset=".25" stopColor="var(--star-violet)" />
                <stop offset=".5" stopColor="var(--star-rose)" />
                <stop offset=".75" stopColor="var(--star-teal)" />
                <stop offset="1" stopColor="var(--star-blue)" />
              </linearGradient>
            </defs>
          </SparklesIcon>
        ) : <SparklesIcon />
      } aria-label={asking ? '正在回答，查看进度' : '向知识库提问'} title="向知识库提问" onClick={() => openAsk()} />}
      {site.features.favorites && <Button variant="ghost" className="favorite-trigger" icon={<BookmarkIcon />} data-count={count ? (count > 99 ? "99+" : count) : undefined} aria-label="我的收藏" title={`我的收藏（${count}）`} onClick={openFavorites} />}
      {site.app.theme.allowSwitch && <Button variant="ghost" className="theme-trigger" icon={dark ? <SunIcon key="sun" /> : <MoonIcon key="moon" />} aria-label={themeLabel} title={themeLabel} onClick={() => setTheme(dark ? 'light' : 'dark')} />}
      {site.features.tags && <Button variant="ghost" icon={<Tags />} aria-label="标签与分类" title="标签与分类"
        aria-current={route.name === 'topics' ? 'page' : undefined} onClick={() => navigate('topics')} />}
      <div id="outline-slot" />
    </nav>
  );
  const sidebar = (
    <aside className="side mu-compact flex h-full w-full select-none flex-col bg-mu-canvas text-mu-text-secondary" aria-label="导航">
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 px-3">
        {brand}
        {mobile
          ? <Button variant="ghost" icon={<CloseIcon />} aria-label="关闭目录" onClick={() => setNavOpen(false)} />
          : <Button variant="ghost" icon={<PanelLeftClose />} aria-label="收起文档目录" title="收起文档目录"
              aria-controls="document-rail" aria-expanded={!collapsed} onClick={toggle} />}
      </div>
      <div className="mx-3 border-t border-mu-line/70" />
      <div className="min-h-0 grow overflow-y-auto overscroll-contain px-3 py-3">
        {tree && <Sidebar tree={tree.tree} currentPath={currentPath} defaultExpanded={site.ui.navDefaultExpanded} onNavigate={() => setNavOpen(false)} />}
      </div>
      <div className="side-foot flex items-center justify-center gap-2 px-5 py-3 mu-caption">
        <span>{tree?.docs.length ?? site.stats?.docs ?? 0} 篇文档</span>
      </div>
    </aside>
  );

  return (
    <div ref={shell} className="shell" data-left-closed={collapsed} style={{ '--app-sidebar-width': width + 'px' } as CSSProperties}>
      {mobile ? (
        <Drawer.Root side="start" open={navOpen} onOpenChange={setNavOpen}>
          <Drawer.Popup variant="bare" closeLabel="关闭目录" className="w-72 max-w-[calc(100%-2rem)]">
            <Drawer.Title className="mu-visually-hidden">导航</Drawer.Title>
            {sidebar}
          </Drawer.Popup>
        </Drawer.Root>
      ) : (
        <div id="document-rail" inert={collapsed} className="sticky top-0 h-dvh border-e border-mu-line/70">
          {sidebar}
          <SidebarResizeHandle width={width} minWidth={minWidth} maxWidth={maxWidth} onWidthChange={setWidth} targetRef={shell} />
        </div>
      )}
      <div className="shell-main">
        <header className="topbar sticky top-0 z-20 flex w-full items-center gap-1 border-b border-mu-line/70 bg-mu-canvas/90 px-2 backdrop-blur-md">
          {!mobile && collapsed && (
            <Button variant="ghost" icon={<PanelLeftOpen />} aria-label="展开文档目录" title="展开文档目录"
              aria-controls="document-rail" aria-expanded={false} onClick={toggle} />
          )}
          {mobile && <>
            <Button variant="ghost" icon={<MenuIcon />} aria-label="打开目录" onClick={() => setNavOpen(true)} />
            {brand}
          </>}
          {actions}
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
