import { Button, Dialog, Drawer } from '@usememos/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from './lib/api';
import type { SiteConfig, TreeResponse } from './lib/types';
import { applyTheme, storedTheme, watchSystemTheme } from './lib/theme';
import { useRoute } from './lib/router';
import Shell from './components/Shell';
import SearchPanel from './components/SearchPanel';
import AskPanel from './components/AskPanel';
import FavoritesDrawer from './components/FavoritesDrawer';
import Home from './pages/Home';
import Topics from './pages/Topics';
import Directory, { directoryTrail } from './pages/Directory';
import DocPage from './pages/DocPage';
import NotFound from './pages/NotFound';
import { AlertIcon } from './components/Icons';
import { AppContext, SiteContext, type AppContextValue, type ToastKind } from './lib/app-context';

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

type Panel = 'none' | 'search' | 'ask';

export default function App() {
  const route = useRoute();
  const [tree, setTree] = useState<TreeResponse | null>();
  useEffect(() => {
    let active = true;
    api.tree().then(data => { if (active) setTree(data); }).catch(() => { if (active) setTree(null); });
    return () => { active = false; };
  }, []);
  // Existing /d links can name a folder. Resolve them against the same tree as the sidebar.
  const trail = route.name === 'doc' && tree ? directoryTrail(tree.tree, route.path) : [];
  const [site, setSite] = useState<SiteConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [panel, setPanel] = useState<Panel>('none');
  const [panelQuery, setPanelQuery] = useState('');
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(1);
  const toastTimers = useRef<number[]>([]);

  const toast = useCallback((message: string, kind: ToastKind = 'info') => {
    const id = toastId.current++;
    setToasts((list) => [...list.slice(-3), { id, message, kind }]);
    const timer = window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3200);
    toastTimers.current.push(timer);
  }, []);

  useEffect(() => () => toastTimers.current.forEach((timer) => window.clearTimeout(timer)), []);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || (panel === 'none' && !favoritesOpen)) return;
    const update = () => document.documentElement.style.setProperty('--visual-height', viewport.height + 'px');
    update();
    viewport.addEventListener('resize', update);
    return () => {
      viewport.removeEventListener('resize', update);
      document.documentElement.style.removeProperty('--visual-height');
    };
  }, [panel, favoritesOpen]);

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
      document.documentElement.dataset.motion = data.ui.animations ? 'auto' : 'off';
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

  useEffect(() => {
    setNavOpen(false);
  }, [route]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k' && site?.features.search) {
        event.preventDefault();
        setPanelQuery('');
        setPanel((current) => (current === 'search' ? 'none' : 'search'));
      } else if (mod && event.key.toLowerCase() === 'j') {
        if (!site?.features.agent) return;
        event.preventDefault();
        setPanelQuery('');
        setPanel((current) => (current === 'ask' ? 'none' : 'ask'));
      } else if (event.key === 'Escape') {
        setPanel('none');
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
            openSearch: (query = '') => {
              setPanelQuery(query);
              setPanel('search');
            },
            openAsk: (query = '') => {
              setPanelQuery(query);
              setPanel('ask');
            },
            closeSearch: () => setPanel('none'),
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
        <Button variant="primary" type="button" className="btn primary" onClick={() => void loadSite()}>
          重试
        </Button>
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

  return (
    <SiteContext.Provider value={site}>
      <AppContext.Provider value={contextValue}>
        <Shell tree={tree ?? null} route={route} asking={asking}>
          {route.name === 'home' && <Home />}
          {route.name === 'topics' && (site.features.tags ? <Topics key={JSON.stringify(route.topic)} topic={route.topic} /> : <NotFound />)}
          {route.name === 'doc' && (tree === undefined ? <div className="page" role="status">正在加载…</div>
            : trail.length ? <Directory trail={trail} /> : <DocPage path={route.path} />)}
          {route.name === 'notfound' && <NotFound />}
        </Shell>
        <Dialog.Root open={panel === 'search'} onOpenChange={(open) => { if (!open) setPanel('none'); }}>
          <Dialog.Popup variant="bare" className="search-panel" closeLabel="关闭">
            <Dialog.Title className="mu-visually-hidden">搜索知识库</Dialog.Title>
            <SearchPanel
            initialQuery={panelQuery}
            onClose={() => setPanel('none')}
            onAsk={(question) => {
              setPanelQuery(question);
              setPanel('ask');
            }}
          />
          </Dialog.Popup>
        </Dialog.Root>
        <AskPanel
          busy={asking} setBusy={setAsking}
          hidden={panel !== 'ask'}
          initialQuery={panelQuery}
          onClose={() => setPanel('none')}
          onSearch={(keyword) => {
            setPanelQuery(keyword);
            setPanel('search');
          }}
        />
        <Drawer.Root open={favoritesOpen} onOpenChange={(open) => { if (!open) setFavoritesOpen(false); }}>
          <Drawer.Popup variant="bare" className="favorites-popup" closeLabel="关闭">
            <Drawer.Title className="mu-visually-hidden">我的收藏</Drawer.Title>
            <FavoritesDrawer onClose={() => setFavoritesOpen(false)} />
          </Drawer.Popup>
        </Drawer.Root>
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
