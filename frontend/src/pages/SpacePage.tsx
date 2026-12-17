import { useEffect, useMemo, useState } from 'react';
import { api, href } from '../lib/api';
import { navigate, type Route } from '../lib/router';
import { useApp, useSite } from '../lib/app-context';
import type { TreeResponse } from '../lib/types';
import Sidebar from '../components/Sidebar';
import DocPage from './DocPage';
import SpaceOverview from './SpaceOverview';
import NotFound from './NotFound';
import { AlertIcon } from '../components/Icons';

export default function SpacePage({ route }: { route: Route }) {
  const site = useSite();
  const { navOpen, setNavOpen } = useApp();
  const spaceId = route.name === 'space' || route.name === 'doc' ? route.spaceId : '';
  const space = useMemo(() => site.spaces.find((s) => s.id === spaceId) ?? null, [site.spaces, spaceId]);
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const currentPath = route.name === 'doc' ? route.path : null;

  useEffect(() => {
    if (!space) return;
    let alive = true;
    setError(null);
    void api
      .tree(space.id)
      .then((data) => {
        if (alive) setTree(data);
      })
      .catch((err) => {
        if (alive) setError((err as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [space]);

  // Reset scroll when the document changes.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [spaceId, currentPath]);

  if (!space) return <NotFound />;

  return (
    <div className="reading-shell">
      <div className={`sidebar-panel${navOpen ? ' open' : ''}`}>
        {tree ? (
          <Sidebar
            spaceId={space.id}
            spaceName={space.name}
            tree={tree.tree}
            currentPath={currentPath}
            defaultExpanded={site.ui.navDefaultExpanded}
            onNavigate={() => setNavOpen(false)}
            onClose={() => setNavOpen(false)}
          />
        ) : (
          <div className="sidebar sidebar--loading">
            <span className="spinner" /> 加载目录…
          </div>
        )}
      </div>
      {navOpen && <button type="button" className="drawer-backdrop" aria-label="关闭目录" onClick={() => setNavOpen(false)} />}

      <div className="reading-content">
        {error && (
          <div className="notice error">
            <AlertIcon />
            <div>
              <strong>目录加载失败</strong>
              <p>{error}</p>
            </div>
          </div>
        )}
        {!tree && !error && (
          <div className="doc-layout">
            <article className="doc">
              <div className="skeleton-title" />
              <div className="skeleton-line" />
              <div className="skeleton-line" />
            </article>
          </div>
        )}
        {tree && route.name === 'doc' && <DocPage spaceId={space.id} path={route.path} spaceName={space.name} />}
        {tree && route.name === 'space' && (
          <SpaceOverview
            space={space}
            tree={tree}
            onOpen={(path) => navigate(`s/${space.id}/${path}`)}
            onOpenSpaceHome={() => navigate(`s/${space.id}`)}
          />
        )}
        {tree && <TreeWarnings warnings={tree.warnings} />}
      </div>
    </div>
  );
}

function TreeWarnings({ warnings }: { warnings: string[] }) {
  const [open, setOpen] = useState(false);
  if (warnings.length === 0) return null;
  return (
    <div className="tree-warnings">
      <button type="button" className="linkish" onClick={() => setOpen((v) => !v)}>
        {open ? '隐藏' : '显示'} {warnings.length} 条扫描提示
      </button>
      {open && (
        <ul>
          {warnings.slice(0, 20).map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function spaceHomeHref(spaceId: string): string {
  return href(`s/${spaceId}`);
}
