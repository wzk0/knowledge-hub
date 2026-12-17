import { useEffect, useState } from 'react';
import { navigate } from '../lib/router';
import type { TreeNode } from '../lib/types';
import { ChevronDown, ChevronRight, DiagramIcon, ExpandCollapseIcon, FileIcon, FolderIcon, FolderOpenIcon, HistoryIcon, HomeIcon, MindmapIcon } from './Icons';
import { prefetchDoc } from '../lib/docCache';

interface SidebarProps {
  tree: TreeNode[];
  currentPath: string | null;
  defaultExpanded: boolean;
  onNavigate?: () => void;
}

function storageKey(): string {
  return 'kh.nav.collapsed';
}

function loadCollapsed(defaultExpanded: boolean, tree: TreeNode[]): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey());
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    }
  } catch {
    /* fall through */
  }
  if (defaultExpanded) return new Set();
  const all = new Set<string>();
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        all.add(node.path);
        walk(node.children ?? []);
      }
    }
  };
  walk(tree);
  return all;
}

function ancestorsOf(path: string): string[] {
  const parts = path.split('/');
  const out: string[] = [];
  for (let i = 1; i < parts.length; i += 1) out.push(parts.slice(0, i).join('/'));
  return out;
}

/**
 * Document tree rendered as Memos sidebar sections: 28px rows, 6px radius, a 20px leading
 * slot, a count rail at the end, and one `current` fill for the open document.
 */
export default function Sidebar({ tree, currentPath, defaultExpanded, onNavigate }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed(defaultExpanded, tree));

  // Expand the current document's ancestors whenever the route changes.
  useEffect(() => {
    if (!currentPath) return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const ancestor of ancestorsOf(currentPath)) if (next.delete(ancestor)) changed = true;
      if (!changed) return prev;
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  }, [currentPath]);

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  };

  const allPaths = new Set<string>();
  const collect = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        allPaths.add(node.path);
        collect(node.children ?? []);
      }
    }
  };
  collect(tree);
  const toggleAll = () => {
    setCollapsed((prev) => {
      const next = prev.size < allPaths.size ? new Set(allPaths) : new Set<string>();
      localStorage.setItem(storageKey(), JSON.stringify([...next]));
      return next;
    });
  };

  const open = (path: string) => {
    navigate(`d/${path.split('/').map(encodeURIComponent).join('/')}`);
    onNavigate?.();
  };

  return (
    <section className="side-section" aria-label="文档目录">
      <div className="side-section-head">
        <h2>目录</h2>
        <button type="button" className="side-section-more" aria-label="全部展开或收起" title="全部展开 / 收起" onClick={toggleAll}>
          <ExpandCollapseIcon />
        </button>
      </div>
      <div className="side-rows">
        {tree.length === 0 && <p className="tree-empty">还没有文档</p>}
        {tree.map((node) => (
          <Node key={node.path} node={node} currentPath={currentPath} collapsed={collapsed} onToggle={toggle} onOpen={open} />
        ))}
      </div>
    </section>
  );
}

function Node(props: {
  node: TreeNode;
  currentPath: string | null;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const { node, currentPath, collapsed, onToggle, onOpen } = props;
  const selected = node.type === 'doc' && currentPath === node.path;
  const base = node.path.split('/').pop() ?? '';
  const docIcon = /^(readme|index)\.(md|markdown)$/i.test(base)
    ? <HomeIcon />
    : /^changelog\./i.test(base)
      ? <HistoryIcon />
      : node.hasMindmap
        ? <MindmapIcon />
        : node.hasDiagram
          ? <DiagramIcon />
          : <FileIcon />;

  // A directory whose only content is README/index collapses to one document row.
  if (node.type === 'dir') {
    const only = node.children?.length === 1 ? node.children[0] : undefined;
    if (only && only.type === 'doc' && /^(readme|index)\.(md|markdown)$/i.test(only.name)) {
      const leafSelected = currentPath === only.path;
      return (
        <button
          type="button"
          aria-current={leafSelected ? 'page' : undefined}
          className={`side-row side-row--leaf${leafSelected ? ' current' : ''}`}
          onMouseEnter={() => prefetchDoc(only.path)}
          onFocus={() => prefetchDoc(only.path)}
          onClick={() => onOpen(only.path)}
        >
          <span className="side-row-chevron" aria-hidden="true" />
          <span className="side-row-icon">{<FolderIcon />}</span>
          <span className="side-row-label">{node.title || only.title}</span>
          {typeof node.childCount === 'number' && <span className="side-row-count">{node.childCount}</span>}
        </button>
      );
    }
  }

  if (node.type === 'doc') {
    return (
      <button
        type="button"
        className={`side-row side-row--leaf${selected ? ' current' : ''}`}
        onMouseEnter={() => prefetchDoc(node.path)}
        onFocus={() => prefetchDoc(node.path)}
        onClick={() => onOpen(node.path)}
        aria-current={selected ? 'page' : undefined}
      >
        <span className="side-row-chevron" aria-hidden="true" />
        <span className="side-row-icon">{docIcon}</span>
        <span className="side-row-label">{node.title}</span>
      </button>
    );
  }

  const expanded = !collapsed.has(node.path);
  const isAncestor = currentPath ? currentPath.startsWith(`${node.path}/`) : false;
  return (
    <>
      <button
        type="button"
        className={`side-row side-row--dir${isAncestor ? ' ancestor' : ''}`}
        onClick={() => onToggle(node.path)}
        aria-expanded={expanded}
      >
        <span className="side-row-chevron">{expanded ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="side-row-icon">{expanded ? <FolderOpenIcon /> : <FolderIcon />}</span>
        <span className="side-row-label">{node.title}</span>
        {typeof node.childCount === 'number' && <span className="side-row-count">{node.childCount}</span>}
      </button>
      {expanded && (
        <div className="side-children">
          {(node.children ?? []).map((child) => (
            <Node key={child.path} node={child} currentPath={currentPath} collapsed={collapsed} onToggle={onToggle} onOpen={onOpen} />
          ))}
        </div>
      )}
    </>
  );
}

