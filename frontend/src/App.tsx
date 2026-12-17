import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from './lib/api';
import type { SiteConfig } from './lib/types';
import { applyTheme, storedTheme, watchSystemTheme } from './lib/theme';
import { useRoute } from './lib/router';
import Header from './components/Header';
import SearchPanel from './components/SearchPanel';
import FavoritesDrawer from './components/FavoritesDrawer';
import Home from './pages/Home';
import SpacePage from './pages/SpacePage';
import NotFound from './pages/NotFound';
import { AlertIcon } from './components/Icons';

import { AppContext, SiteContext, type AppContextValue, type ToastKind } from './lib/app-context';

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

export default function App() {
  const route = useRoute();
  const [site, setSite] = useState<SiteConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(1);

  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = toastId.current++;
    setToasts((list) => [...list.slice(-3), { id, message, kind }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3200);
  }, []);

  const loadSite = useCallback(async () => {
    try {
      const data = await api.site();
      setSite(data);
      setError(null);
      const stored = localStorage.getItem('kh.theme');
      const choice = stored ? storedTheme() : data.app.theme.default;
      applyTheme(choice);
      if (data.app.title) document.title = data.app.title;
      if (data.app.language) document.documentElement.lang = data.app.language;
      const root = document.documentElement.style;
      if (data.ui.contentWidth) root.setProperty('--content-width', data.ui.contentWidth);
      if (data.ui.fontSize) root.setProperty('--content-font-size', data.ui.fontSize);
      if (data.ui.lineHeight) root.setProperty('--content-line-height', String(data.ui.lineHeight));
      if (data.ui.fontFamily && !['system', 'sans', 'sans-serif'].includes(data.ui.fontFamily)) {
        root.setProperty('--content-font', data.ui.fontFamily);
      }
      if (data.ui.codeFont && !['mono', 'monospace'].includes(data.ui.codeFont)) {
        root.setProperty('--code-font', data.ui.codeFont);
      }
      if (data.app.branding.favicon) {
        let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (!link) {
          link = document.createElement('link');
          link.rel = 'icon';
          document.head.appendChild(link);
        }
        link.href = data.app.branding.favicon;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '无法连接到知识库服务');
    }
  }, []);

  useEffect(() => {
    void loadSite();
    return watchSystemTheme();
  }, [loadSite]);

  // Close the mobile drawer when the route changes.
  useEffect(() => {
    setNavOpen(false);
  }, [route]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (site?.features.search) setSearchOpen((open) => !open);
      } else if (event.key === 'Escape') {
        setSearchOpen(false);
        setFavoritesOpen(false);
        setNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [site]);

  const contextValue = useMemo<AppContextValue | null>(
    () =>
      site
        ? {
            site,
            openSearch: () => setSearchOpen(true),
            closeSearch: () => setSearchOpen(false),
            openFavorites: () => setFavoritesOpen(true),
            navOpen,
            setNavOpen,
            toast,
          }
        : null,
    [site, navOpen, toast],
  );

  if (error) {
    return (
      <div className="boot-error">
        <AlertIcon />
        <h1>知识库暂时不可用</h1>
        <p>{error}</p>
        <button type="button" className="btn primary" onClick={() => void loadSite()}>
          重试
        </button>
      </div>
    );
  }

  if (!site || !contextValue) {
    return (
      <div className="boot-loading" role="status" aria-live="polite">
        <span className="spinner" /> 正在加载知识库…
      </div>
    );
  }

  const isReading = route.name === 'space' || route.name === 'doc';

  return (
    <SiteContext.Provider value={site}>
      <AppContext.Provider value={contextValue}>
        <div className={`app-shell${isReading ? ' app-shell--reading' : ''}`}>
          <Header reading={isReading} />
          <main className="app-main" id="main">
            {route.name === 'home' && <Home />}
            {isReading && <SpacePage route={route} />}
            {route.name === 'notfound' && <NotFound />}
          </main>
          {site.app.footer.enabled && (
            <footer className="app-footer">
              <span>{site.app.footer.text || site.app.name}</span>
              {site.app.footer.copyright && <span>· {site.app.footer.copyright}</span>}
              {site.status?.version && <span className="muted">v{site.status.version}</span>}
            </footer>
          )}
        </div>
        {searchOpen && <SearchPanel onClose={() => setSearchOpen(false)} />}
        {favoritesOpen && <FavoritesDrawer onClose={() => setFavoritesOpen(false)} />}
        <div className="toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast--${t.kind}`}>
              {t.message}
            </div>
          ))}
        </div>
      </AppContext.Provider>
    </SiteContext.Provider>
  );
}
