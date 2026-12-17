import type { SiteConfig, TreeResponse, TreeNode } from '../lib/types';
import { href } from '../lib/api';
import { useSite } from '../lib/app-context';
import { relativeDate } from './Home';
import { ArrowRight, BookIcon, ClockIcon } from '../components/Icons';

interface Props {
  space: SiteConfig['spaces'][number];
  tree: TreeResponse;
  onOpen: (path: string) => void;
  onOpenSpaceHome: () => void;
}

export default function SpaceOverview({ space, tree, onOpen }: Props) {
  const site = useSite();
  const docs = [...tree.docs].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const recent = docs.slice(0, 6);
  const mostRecent = docs[0]?.updatedAt ?? null;
  const dirs = tree.tree.filter((node) => node.type === 'dir');
  const rootDocs = tree.tree.filter((node) => node.type === 'doc');

  return (
    <div className="space-overview">
      <header className="space-hero">
        <div className="space-hero-icon" aria-hidden="true">
          <BookIcon />
        </div>
        <div>
          <h1>{space.name}</h1>
          {space.description && <p className="lede">{space.description}</p>}
          <div className="space-hero-meta">
            <span>{docs.length} 篇文档</span>
            {mostRecent && site.ui.showUpdatedAt && (
              <span>
                <ClockIcon /> 最近更新 {relativeDate(mostRecent)}
              </span>
            )}
            {space.git && <span className="pill">Git 同步</span>}
          </div>
        </div>
      </header>

      {rootDocs.length > 0 && (
        <section className="overview-section">
          <h2>从这里开始</h2>
          <ul className="doc-links">
            {rootDocs.map((node) => (
              <li key={node.path}>
                <a
                  href={href(`s/${space.id}/${node.path}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpen(node.path);
                  }}
                >
                  <span className="doc-links-title">{node.title}</span>
                  {node.description && <span className="doc-links-desc">{node.description}</span>}
                  <ArrowRight />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dirs.length > 0 && (
        <section className="overview-section">
          <h2>目录</h2>
          <div className="dir-grid">
            {dirs.map((dir) => (
              <div key={dir.path} className="dir-card">
                <div className="dir-head">
                  <span className="dir-name">{dir.title}</span>
                  <span className="dir-count">{dir.childCount ?? 0}</span>
                </div>
                <ul>
                  {(dir.children ?? [])
                    .slice(0, 6)
                    .map((child) => (
                      <li key={child.path}>
                        {child.type === 'doc' ? (
                          <a
                            href={href(`s/${space.id}/${child.path.split('/').map(encodeURIComponent).join('/')}`)}
                            onClick={(event) => {
                              event.preventDefault();
                              onOpen(child.path);
                            }}
                          >
                            {child.title}
                          </a>
                        ) : (
                          <span className="dir-sub">{child.title}</span>
                        )}
                      </li>
                    ))}
                  {(dir.childCount ?? 0) > 6 && <li className="muted">…</li>}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {site.ui.showRecentDocuments && recent.length > 0 && (
        <section className="overview-section">
          <h2>最近更新</h2>
          <ul className="recent-list compact">
            {recent.map((doc) => (
              <li key={doc.path}>
                <a
                  href={href(`s/${space.id}/${doc.path.split('/').map(encodeURIComponent).join('/')}`)}
                  onClick={(event) => {
                    event.preventDefault();
                    onOpen(doc.path);
                  }}
                >
                  <span className="recent-title">{doc.title}</span>
                  <span className="muted">{relativeDate(doc.updatedAt)}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {docs.length === 0 && (
        <div className="notice info">
          <p>
            这个知识空间还没有内容。把 Markdown 文件放进 <code>{space.id}</code> 的内容目录即可（目录由服务器配置决定，前端不提供编辑入口）。
          </p>
        </div>
      )}
    </div>
  );
}

export function countDocs(nodes: TreeNode[]): number {
  return nodes.reduce((n, node) => n + (node.type === 'doc' ? 1 : countDocs(node.children ?? [])), 0);
}
