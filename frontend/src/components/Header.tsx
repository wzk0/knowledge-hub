import { useEffect, useRef, useState } from 'react';
import { href } from '../lib/api';
import { navigate } from '../lib/router';
import { BookmarkIcon, MenuIcon, MoonIcon, SearchIcon, SunIcon, SystemIcon } from './Icons';
import { useApp, useSite } from '../lib/app-context';
import { applyTheme, storedTheme, type ThemeChoice } from '../lib/theme';
import { favoritesDb, onFavoritesChanged } from '../lib/favorites';

export default function Header({ reading }: { reading: boolean }) {
  const { site, openSearch, openFavorites, setNavOpen } = useApp();
  const site0 = useSite();
  const [theme, setTheme] = useState<ThemeChoice>(() => storedTheme());
  const [count, setCount] = useState<number>(0);
  const [spaceMenu, setSpaceMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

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
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'kh.theme' && event.newValue) {
        setTheme(event.newValue as ThemeChoice);
        applyTheme(event.newValue as ThemeChoice);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      alive = false;
      off();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    if (!spaceMenu) return;
    const onClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setSpaceMenu(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [spaceMenu]);

  const cycleTheme = () => {
    const order: ThemeChoice[] = site0.app.theme.allowSwitch ? ['system', 'light', 'dark'] : [storedTheme()];
    const index = order.indexOf(theme);
    const next = order[(index + 1) % order.length] ?? 'system';
    setTheme(next);
    applyTheme(next);
    localStorage.setItem('kh.theme', next);
  };

  const ThemeIcon = theme === 'light' ? SunIcon : theme === 'dark' ? MoonIcon : SystemIcon;

  return (
    <header className="header">
      <div className="header-left">
        {reading && (
          <button type="button" className="icon-btn nav-toggle" aria-label="打开目录" onClick={() => setNavOpen(true)}>
            <MenuIcon />
          </button>
        )}
        <a
          className="brand"
          href={href('')}
          onClick={(event) => {
            event.preventDefault();
            navigate('');
          }}
        >
          {site0.app.branding.logo ? (
            <img className="brand-logo" src={site0.app.branding.logo} alt="" />
          ) : (
            <span className="brand-mark" aria-hidden="true" />
          )}
          <span className="brand-name">{site0.app.name}</span>
        </a>
        {site0.spaces.length > 1 && (
          <div className="space-switch" ref={menuRef}>
            <button type="button" className="space-switch-btn" onClick={() => setSpaceMenu((v) => !v)} aria-expanded={spaceMenu}>
              知识空间
              <span className="chev" aria-hidden="true">▾</span>
            </button>
            {spaceMenu && (
              <div className="space-menu" role="menu">
                {site0.spaces.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSpaceMenu(false);
                      navigate(`s/${space.id}`);
                    }}
                  >
                    <strong>{space.name}</strong>
                    {space.description && <span>{space.description}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="header-actions">
        {site.features.search && site.ui.showSearch && (
          <button type="button" className="search-trigger" onClick={openSearch} aria-label="搜索知识库">
            <SearchIcon />
            <span className="search-trigger-text">搜索</span>
            <kbd>{shortcutLabel(site.ui.searchShortcut)}</kbd>
          </button>
        )}
        {site.features.favorites && site.ui.showFavorites && (
          <button type="button" className="icon-btn" onClick={openFavorites} aria-label="我的收藏" title="我的收藏">
            <BookmarkIcon />
            {count > 0 && <span className="badge">{count > 99 ? '99+' : count}</span>}
          </button>
        )}
        {site.app.theme.allowSwitch && (
          <button type="button" className="icon-btn" onClick={cycleTheme} aria-label="切换主题" title={`主题：${themeLabel(theme)}`}>
            <ThemeIcon />
          </button>
        )}
      </div>
    </header>
  );
}

function themeLabel(theme: ThemeChoice): string {
  return theme === 'light' ? '浅色' : theme === 'dark' ? '深色' : '跟随系统';
}

function shortcutLabel(shortcut: string): string {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  return shortcut.replace(/mod/i, isMac ? '⌘' : 'Ctrl').replace(/\+/g, isMac ? '' : '+');
}
