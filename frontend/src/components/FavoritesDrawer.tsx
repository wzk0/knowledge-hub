import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useSite } from '../lib/app-context';
import type { Favorite } from '../lib/types';
import {
  buildExport,
  downloadJson,
  favoritesDb,
  filterFavorites,
  importFavorites,
  notifyFavoritesChanged,
  onFavoritesChanged,
  sortFavorites,
} from '../lib/favorites';
import { goToJump } from '../lib/jump';
import { BookmarkFilled, CloseIcon, DownloadIcon, TrashIcon, UploadIcon } from './Icons';
import { relativeDate } from '../pages/Home';

export default function FavoritesDrawer({ onClose }: { onClose: () => void }) {
  const site = useSite();
  const { toast } = useApp();
  const [items, setItems] = useState<Favorite[]>([]);
  const [query, setQuery] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = sortFavorites(await favoritesDb.all());
      setItems(list);
      setSelected((prev) => new Set([...prev].filter((id) => list.some((f) => f.id === id))));
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setLoaded(true);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
    return onFavoritesChanged(() => void refresh());
  }, [refresh]);

  const visible = useMemo(() => filterFavorites(items, { query, spaceId }), [items, query, spaceId]);
  const spaces = useMemo(() => [...new Map(items.map((f) => [f.spaceId, f.spaceName])).entries()], [items]);

  const openFavorite = (favorite: Favorite) => {
    onClose();
    goToJump(
      {
        pid: favorite.paragraphId,
        anchor: favorite.anchor,
        favorite: {
          quote: favorite.quote,
          prefix: favorite.prefix,
          suffix: favorite.suffix,
          paragraphId: favorite.paragraphId,
          anchor: favorite.anchor,
        },
      },
      `s/${favorite.spaceId}/${favorite.docPath.split('/').map(encodeURIComponent).join('/')}`,
    );
  };

  const removeOne = async (id: string) => {
    try {
      await favoritesDb.remove(id);
      notifyFavoritesChanged();
      toast('已删除收藏', 'info');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const removeSelected = async () => {
    if (selected.size === 0) return;
    if (!window.confirm(`删除选中的 ${selected.size} 条收藏？此操作不可撤销。`)) return;
    try {
      await favoritesDb.removeMany([...selected]);
      setSelected(new Set());
      notifyFavoritesChanged();
      toast(`已删除 ${selected.size} 条收藏`, 'info');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  const exportAll = () => {
    if (items.length === 0) {
      toast('还没有收藏可以导出', 'info');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson(`knowledge-hub-favorites-${stamp}.json`, buildExport(sortFavorites(items)));
    toast(`已导出 ${items.length} 条收藏`, 'success');
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const report = await importFavorites(text);
      if (report.added > 0) notifyFavoritesChanged();
      else await refresh();
      const parts = [`新增 ${report.added} 条`];
      if (report.duplicates) parts.push(`跳过重复 ${report.duplicates} 条`);
      if (report.invalid) parts.push(`忽略无效 ${report.invalid} 条`);
      if (report.errors.length) parts.push(report.errors.join('；'));
      toast(parts.join('，'), report.errors.length ? 'error' : 'success');
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`, 'error');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="overlay overlay--right" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="我的收藏">
        <header className="drawer-head">
          <div className="drawer-title">
            <BookmarkFilled />
            <span>我的收藏</span>
            <span className="pill">{items.length}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭收藏面板">
            <CloseIcon />
          </button>
        </header>

        <div className="drawer-toolbar">
          <input
            type="search"
            className="drawer-search"
            value={query}
            placeholder="搜索收藏内容、文档名或备注"
            onChange={(event) => setQuery(event.target.value)}
            aria-label="搜索收藏"
          />
          {spaces.length > 1 && (
            <select value={spaceId} onChange={(event) => setSpaceId(event.target.value)} aria-label="按知识空间筛选">
              <option value="">全部空间</option>
              {spaces.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="drawer-actions">
          <button type="button" className="btn ghost small" onClick={exportAll} disabled={items.length === 0}>
            <DownloadIcon /> 导出 JSON
          </button>
          <button type="button" className="btn ghost small" onClick={() => fileRef.current?.click()}>
            <UploadIcon /> 导入 JSON
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importFile(file);
            }}
          />
          <span className="spacer" />
          {selected.size > 0 && (
            <button type="button" className="btn danger small" onClick={() => void removeSelected()}>
              <TrashIcon /> 删除选中 ({selected.size})
            </button>
          )}
        </div>

        <div className="drawer-list">
          {!loaded && <div className="drawer-empty">加载中…</div>}
          {loaded && visible.length === 0 && (
            <div className="drawer-empty">
              <BookmarkFilled />
              <p>{items.length === 0 ? '还没有收藏' : '没有匹配的收藏'}</p>
              <p className="muted small">
                {items.length === 0
                  ? '在任意文档中选中文字，点击旁边的「收藏」按钮即可保存到这里。收藏只存在本浏览器，不会上传服务器。'
                  : '换个关键词或清除筛选条件试试。'}
              </p>
            </div>
          )}
          {visible.map((favorite) => (
            <article key={favorite.id} className={`favorite-card${selected.has(favorite.id) ? ' selected' : ''}`}>
              <div className="favorite-card-head">
                <input
                  type="checkbox"
                  checked={selected.has(favorite.id)}
                  onChange={() => toggle(favorite.id)}
                  aria-label="选择这条收藏"
                />
                <button type="button" className="favorite-doc" onClick={() => openFavorite(favorite)} title={favorite.docPath}>
                  {favorite.docTitle}
                </button>
                <span className="favorite-space">{favorite.spaceName}</span>
              </div>
              <blockquote
                className="favorite-quote"
                onClick={() => openFavorite(favorite)}
                title={`点击定位到原文\n\n…${favorite.prefix}【${favorite.quote}】${favorite.suffix}…`}
              >
                {favorite.quote}
              </blockquote>
              {favorite.note && <p className="favorite-note">{favorite.note}</p>}
              <div className="favorite-card-foot">
                <span className="muted small" title={new Date(favorite.createdAt).toLocaleString('zh-CN')}>
                  {relativeDate(favorite.createdAt)}
                </span>
                {favorite.paragraphId && <span className="muted small mono">{favorite.paragraphId}</span>}
                <span className="spacer" />
                <button type="button" className="linkish" onClick={() => openFavorite(favorite)}>
                  定位
                </button>
                <button type="button" className="icon-btn danger" onClick={() => void removeOne(favorite.id)} aria-label="删除收藏">
                  <TrashIcon />
                </button>
              </div>
            </article>
          ))}
        </div>

        <footer className="drawer-foot">
          收藏仅保存在此浏览器（IndexedDB），不会上传服务器，也不参与备份。
          {site.status?.version ? ` · 版本 v${site.status.version}` : ''}
        </footer>
      </aside>
    </div>
  );
}
