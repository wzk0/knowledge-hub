import { useEffect, useMemo, useState } from 'react';
import { href } from '../lib/api';
import { navigate } from '../lib/router';
import type { TreeNode } from '../lib/types';
import { ChevronDown, ChevronRight, CloseIcon, SearchIcon } from './Icons';

interface SidebarProps {
  spaceId: string;
  spaceName: string;
  tree: TreeNode[];
  currentPath: string | null;
  defaultExpanded: boolean;
  onNavigate?: () => void;
  onClose?: () => void;
}

function storageKey(spaceId: string): string {
  return `kh.nav.${spaceId}`;
}

function loadCollapsed(spaceId: string, defaultExpanded: boolean, tree: TreeNode[]): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey(spaceId));
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    }
  } catch {
    /* fall through to defaults */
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

export default function Sidebar({ spaceId, spaceName, tree, currentPath, defaultExpanded, onNavigate, onClose }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed(spaceId, defaultExpanded, tree));
  const [filter, setFilter] = useState('');

  // Expand the ancestors of the current document on navigation.
  useEffect(() => {
    if (!currentPath) return;
    const ancestors = ancestorsOf(currentPath);
    setCollapsed((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const ancestor of ancestors) {
        if (next.delete(ancestor)) changed = true;
      }
      if (changed) {
        localStorage.setItem(storageKey(spaceId), JSON.stringify([...next]));
        return next;
      }
      return prev;
    });
  }, [currentPath, spaceId]);

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(storageKey(spaceId), JSON.stringify([...next]));
      return next;
    });
  };

  const query = filter.trim().toLowerCase();
  const filtered = useMemo(() => (query ? filterTree(tree, query) : tree), [tree, query]);

  const open = (path: string) => {
    navigate(`s/${spaceId}/${path}`);
    onNavigate?.();
  };

  return (
    <nav className="sidebar" aria-label={`${spaceName} 目录`}>
      <div className="sidebar-head">
        <a
          className="sidebar-space"
          href={href(`s/${spaceId}`)}
          onClick={(event) => {
            event.preventDefault();
            navigate(`s/${spaceId}`);
            onNavigate?.();
          }}
        >
          {spaceName}
        </a>
        {onClose && (
          <button type="button" className="icon-btn" aria-label="关闭目录" onClick={onClose}>
            <CloseIcon />
          </button>
        )}
      </div>
      <label className="sidebar-filter">
        <SearchIcon />
        <input
          type="search"
          value={filter}
          placeholder="筛选标题"
          aria-label="筛选文档标题"
          onChange={(event) => setFilter(event.target.value)}
        />
      </label>
      <div className="sidebar-tree">
        {filtered.length === 0 && <p className="sidebar-empty">{query ? '没有匹配的文档' : '该知识空间还没有文档'}</p>}
        {filtered.map((node) => (
          <Node
            key={node.path}
            spaceId={spaceId}
            node={node}
            depth={0}
            currentPath={currentPath}
            collapsed={collapsed}
            forceExpanded={query.length > 0}
            onToggle={toggle}
            onOpen={open}
          />
        ))}
      </div>
    </nav>
  );
}

function Node(props: {
  spaceId: string;
  node: TreeNode;
  depth: number;
  currentPath: string | null;
  collapsed: Set<string>;
  forceExpanded: boolean;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const { spaceId, node, depth, currentPath, collapsed, forceExpanded, onToggle, onOpen } = props;
  const expanded = forceExpanded || !collapsed.has(node.path);

  if (node.type === 'doc') {
    const active = currentPath === node.path;
    return (
      <a
        href={href(`s/${spaceId}/${node.path.split('/').map(encodeURIComponent).join('/')}`)}
        className={`tree-doc${active ? ' active' : ''}`}
        style={{ paddingLeft: `${12 + depth * 14}px` }}
        aria-current={active ? 'page' : undefined}
        onClick={(event) => {
          event.preventDefault();
          onOpen(node.path);
        }}
      >
        <span className="tree-doc-title">{node.title}</span>
      </a>
    );
  }

  return (
    <div className="tree-dir">
      <button
        type="button"
        className="tree-dir-btn"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => onToggle(node.path)}
        aria-expanded={expanded}
      >
        {expanded ? <ChevronDown /> : <ChevronRight />}
        <span>{node.title}</span>
        {typeof node.childCount === 'number' && <span className="tree-count">{node.childCount}</span>}
      </button>
      {expanded && node.children && (
        <div className="tree-children">
          {node.children.map((child) => (
            <Node key={child.path} spaceId={spaceId} node={child} depth={depth + 1} currentPath={currentPath} collapsed={collapsed} forceExpanded={forceExpanded} onToggle={onToggle} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  );
}

function filterTree(nodes: TreeNode[], query: string): TreeNode[] {
  const out: TreeNode[] = [];
  for (const node of nodes) {
    if (node.type === 'doc') {
      if (node.title.toLowerCase().includes(query) || node.path.toLowerCase().includes(query)) out.push(node);
      continue;
    }
    const children = filterTree(node.children ?? [], query);
    if (children.length > 0 || node.title.toLowerCase().includes(query)) out.push({ ...node, children });
  }
  return out;
}
