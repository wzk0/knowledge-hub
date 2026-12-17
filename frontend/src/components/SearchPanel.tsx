import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { navigate } from '../lib/router';
import { useSite } from '../lib/app-context';
import type { AskResult, SearchResponse } from '../lib/types';
import { loadRecent } from '../lib/recent';
import { goToJump } from '../lib/jump';
import { AlertIcon, ArrowRight, ClockIcon, SearchIcon, SparklesIcon } from './Icons';

type Tab = 'fulltext' | 'agent';

export default function SearchPanel({ onClose }: { onClose: () => void }) {
  const site = useSite();
  const smart = site.features.smartSearch;
  const [tab, setTab] = useState<Tab>('fulltext');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [agent, setAgent] = useState<AskResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [spaceFilter, setSpaceFilter] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recent = useMemo(() => loadRecent().slice(0, 5), []);
  const spaceId = site.spaces.length > 1 ? spaceFilter : '';

  useEffect(() => {
    inputRef.current?.focus();
    const prefill = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === 'string') {
        setQuery(detail);
        setTab('fulltext');
      }
    };
    window.addEventListener('kh:search-prefill', prefill);
    return () => window.removeEventListener('kh:search-prefill', prefill);
  }, []);

  // Debounced full-text search.
  useEffect(() => {
    if (tab !== 'fulltext') return;
    const q = query.trim();
    if (!q) {
      setResults(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;
      api
        .search(q, { space: spaceId || undefined, limit: 20 })
        .then((data) => {
          if (controller.signal.aborted) return;
          setResults(data);
          setSelected(0);
          setError(null);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setError(err instanceof ApiError ? err.message : '搜索失败');
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [query, tab, spaceId]);

  const runAgent = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setAgent(null);
    try {
      const result = await api.ask(q, spaceId || undefined, controller.signal);
      setAgent(result);
      if (result.fallback) setResults(result.fallback);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof ApiError ? err.message : '智能检索失败');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [query, spaceId]);

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  const hits = results?.hits ?? [];

  const openHit = (index: number) => {
    const hit = hits[index];
    if (!hit) return;
    close();
    goToJump({ pid: hit.pid, anchor: hit.anchor, query: results?.query }, `s/${hit.spaceId}/${hit.path.split('/').map(encodeURIComponent).join('/')}`);
  };

  const openUrl = (url: string, anchor?: string | null) => {
    close();
    goToJump({ anchor: anchor ?? null }, url);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((value) => Math.min(value + 1, Math.max(0, hits.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((value) => Math.max(0, value - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (tab === 'agent') void runAgent();
      else if (hits.length > 0) openHit(selected);
      else if (query.trim()) void runAgentIfAvailable();
    }
  };

  const runAgentIfAvailable = async () => {
    if (smart) {
      setTab('agent');
      await runAgent();
    }
  };

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`);
    active?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <div className="overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="search-panel" role="dialog" aria-modal="true" aria-label="搜索知识库">
        <div className="search-input-row">
          <SearchIcon />
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder={tab === 'agent' ? '描述你的问题，例如：LIS 报告无法回传怎么排查？' : '搜索标题、正文、标签…'}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="搜索关键词"
            spellCheck={false}
          />
          {site.spaces.length > 1 && (
            <select
              className="search-space"
              value={spaceFilter}
              onChange={(event) => setSpaceFilter(event.target.value)}
              aria-label="限定知识空间"
            >
              <option value="">全部空间</option>
              {site.spaces.map((space) => (
                <option key={space.id} value={space.id}>
                  {space.name}
                </option>
              ))}
            </select>
          )}
          {busy && <span className="spinner" />}
          <button type="button" className="close-btn" onClick={close} aria-label="关闭搜索">
            Esc
          </button>
        </div>

        {smart && (
          <div className="search-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'fulltext'} className={tab === 'fulltext' ? 'active' : ''} onClick={() => setTab('fulltext')}>
              全文搜索
            </button>
            <button type="button" role="tab" aria-selected={tab === 'agent'} className={tab === 'agent' ? 'active' : ''} onClick={() => setTab('agent')}>
              <SparklesIcon /> 智能检索
            </button>
            <span className="search-hint">{tab === 'agent' ? '回车提问 · 依据知识库文档回答' : '↑↓ 选择 · 回车打开'}</span>
          </div>
        )}

        <div className="search-body" ref={listRef}>
          {error && (
            <div className="notice error small">
              <AlertIcon /> {error}
            </div>
          )}

          {tab === 'fulltext' && (
            <>
              {!query.trim() && (
                <div className="search-empty">
                  {recent.length > 0 ? (
                    <>
                      <div className="search-empty-title">
                        <ClockIcon /> 最近浏览
                      </div>
                      <ul className="recent-links">
                        {recent.map((visit) => (
                          <li key={`${visit.spaceId}:${visit.path}`}>
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                navigate(`s/${visit.spaceId}/${visit.path.split('/').map(encodeURIComponent).join('/')}`);
                              }}
                            >
                              <span>{visit.title}</span>
                              <span className="muted">{visit.spaceName}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="muted">输入关键词开始搜索。支持中文、标签、多关键词组合。</p>
                  )}
                </div>
              )}
              {query.trim() && results && results.total === 0 && !busy && (
                <div className="search-empty">
                  <p>没有找到“{query.trim()}”相关的内容。</p>
                  {smart && (
                    <button type="button" className="btn ghost" onClick={() => void runAgentIfAvailable()}>
                      <SparklesIcon /> 改用智能检索试试
                    </button>
                  )}
                </div>
              )}
              {hits.length > 0 && (
                <>
                  <div className="search-summary">
                    <span>
                      {results?.total} 条结果 · {results?.took}ms{results?.partial ? ' · 部分关键词未命中' : ''}
                    </span>
                    {results && results.spaces.length > 1 && (
                      <span className="muted">
                        {results.spaces.map((s) => `${s.name} ${s.count}`).join(' · ')}
                      </span>
                    )}
                  </div>
                  <ul className="search-results">
                    {hits.map((hit, index) => (
                      <li key={`${hit.spaceId}:${hit.path}:${hit.pid ?? ''}`}>
                        <button
                          type="button"
                          data-index={index}
                          className={index === selected ? 'selected' : ''}
                          onMouseEnter={() => setSelected(index)}
                          onClick={() => openHit(index)}
                        >
                          <div className="hit-head">
                            <span className="hit-title">{hit.title}</span>
                            <span className="hit-space">{hit.spaceName}</span>
                            {hit.matchedFields.includes('title') && <span className="hit-field">标题</span>}
                            {hit.matchedFields.includes('tags') && <span className="hit-field">标签</span>}
                          </div>
                          <div className="hit-snippet" dangerouslySetInnerHTML={{ __html: sanitizeSnippet(hit.snippet) }} />
                          <div className="hit-path">
                            {hit.path}
                            {hit.anchor ? `#${hit.anchor}` : ''}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}

          {tab === 'agent' && (
            <div className="agent-area">
              {!agent && !busy && (
                <div className="search-empty">
                  <p>用自然语言描述问题，系统只在授权的知识空间里检索并给出带出处的回答。</p>
                  <p className="muted small">Agent 不可用时会自动降级为普通搜索结果。</p>
                </div>
              )}
              {busy && (
                <div className="agent-loading">
                  <span className="spinner" /> 正在检索并整理资料…
                </div>
              )}
              {agent && <AgentResult result={agent} onOpenCitation={openUrl} onOpenFallback={openHit} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function AgentResult({ result, onOpenCitation, onOpenFallback }: { result: AskResult; onOpenCitation: (url: string, anchor?: string | null) => void; onOpenFallback: (index: number) => void }) {
  const site = useSite();
  if (result.status !== 'ok') {
    return (
      <div className="agent-degraded">
        <div className="notice warn small">
          <AlertIcon />
          <div>
            <strong>{statusLabel(result.status)}</strong>
            <p>{result.message ?? '智能检索暂不可用，以下为普通搜索结果。'}</p>
          </div>
        </div>
        {result.fallback && <FallbackList response={result.fallback} onOpen={onOpenFallback} />}
      </div>
    );
  }
  return (
    <div className="agent-result">
      <div className="agent-answer">
        <div className="agent-answer-label">
          <SparklesIcon /> 回答
          {result.cached && <span className="pill">缓存</span>}
          {result.took > 0 && <span className="muted small">{Math.round(result.took / 1000)}s</span>}
        </div>
        <div className="agent-answer-text">{result.answer}</div>
      </div>
      {result.message && <div className="notice info small">{result.message}</div>}
      {result.citations.length > 0 && (
        <div className="agent-citations">
          <div className="agent-answer-label">出处（已校验）</div>
          <ul>
            {result.citations.map((citation) => (
              <li key={`${citation.spaceId}:${citation.path}:${citation.anchor ?? ''}`}>
                <button type="button" onClick={() => onOpenCitation(citation.url, citation.anchor)}>
                  <span className="cite-title">{citation.title}</span>
                  <span className="cite-path">
                    {citation.spaceName} · {citation.path}
                    {citation.anchor ? `#${citation.anchor}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.usedDocuments.length > 0 && (
        <div className="agent-used">
          <div className="agent-answer-label">参考文档</div>
          <ul>
            {result.usedDocuments.slice(0, site.ui.relatedLimit + 4).map((doc) => (
              <li key={`${doc.spaceId}:${doc.path}`}>
                <button type="button" onClick={() => onOpenCitation(doc.url)}>
                  {doc.title}
                  <ArrowRight />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.fallback && <FallbackList response={result.fallback} onOpen={onOpenFallback} />}
    </div>
  );
}

function FallbackList({ response, onOpen }: { response: SearchResponse; onOpen: (index: number) => void }) {
  if (response.hits.length === 0) return null;
  return (
    <div className="agent-fallback">
      <div className="agent-answer-label">普通搜索结果（{response.total}）</div>
      <ul className="search-results">
        {response.hits.slice(0, 8).map((hit, index) => (
          <li key={`${hit.spaceId}:${hit.path}:${hit.pid ?? ''}`}>
            <button type="button" onClick={() => onOpen(index)}>
              <div className="hit-head">
                <span className="hit-title">{hit.title}</span>
                <span className="hit-space">{hit.spaceName}</span>
              </div>
              <div className="hit-snippet" dangerouslySetInnerHTML={{ __html: sanitizeSnippet(hit.snippet) }} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function statusLabel(status: AskResult['status']): string {
  switch (status) {
    case 'disabled':
      return '智能检索未启用';
    case 'unavailable':
      return 'Agent 当前不可用';
    case 'timeout':
      return '智能检索超时';
    case 'cancelled':
      return '已取消';
    case 'busy':
      return '任务已满';
    default:
      return '智能检索失败';
  }
}

/** Snippets come from our own search index and only ever contain <mark>. */
function sanitizeSnippet(html: string): string {
  return html.replace(/<(?!\/?mark>)[^>]*>/g, '');
}
