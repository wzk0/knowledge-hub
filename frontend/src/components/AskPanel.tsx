import { BookOpen } from 'lucide-react';
import AskProgressView from './AskProgressView';
import ClearInput from './ClearInput';
import { Button, Dialog } from '@usememos/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { loadAskSnapshot, patchAskSnapshot } from '../lib/askStore';
import { goToJump } from '../lib/jump';
import { useApp, useSite } from '../lib/app-context';
import type { AskProgress, AskResult, SearchHit } from '../lib/types';
import AnswerText from './AnswerText';
import { AlertIcon, ArrowRight, CloseIcon, CopyIcon, SearchIcon, SparklesIcon } from './Icons';

interface Props {
  hidden: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
  initialQuery: string;
  onClose: () => void;
  onSearch: (keyword: string) => void;
}

const RECENT_KEY = 'kh.agent.recent';

function loadQuestions(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveQuestion(question: string): void {
  const list = [question, ...loadQuestions().filter((item) => item !== question)].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

type Health = { enabled: boolean; available: boolean; version: string | null; reason: string | null; provider: string };

export default function AskPanel({ busy, setBusy, hidden, initialQuery, onClose, onSearch }: Props) {
  const site = useSite();
  const { toast } = useApp();
  const saved = loadAskSnapshot();
  const [question, setQuestion] = useState(initialQuery || saved.question);
  const [result, setResult] = useState<AskResult | null>(saved.result);
  const [events, setEvents] = useState<AskProgress[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(saved.error);
  const [health, setHealth] = useState<Health | null>(null);
  const [recent, setRecent] = useState<string[]>(() => loadQuestions());
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);


  // Only an explicit prefill (from search or a tag) replaces the saved question;
  // reopening the panel with no query must keep what the reader asked before.
  useEffect(() => {
    if (!hidden && initialQuery) {
      setQuestion(initialQuery);
    }
  }, [hidden, initialQuery]);

  // Persist the draft and the last answer for the next open.
  useEffect(() => {
    patchAskSnapshot({ question, result, error });
  }, [question, result, error]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const savedTop = loadAskSnapshot().scrollTop;
    // The answer is laid out after mount; re-apply the saved position across a
    // couple of frames (and once more after fonts settle) so it is not clamped
    // to 0 by an empty scroll area.
    if (savedTop > 0) {
      const apply = () => {
        body.scrollTop = savedTop;
      };
      apply();
      const raf = requestAnimationFrame(() => {
        apply();
        requestAnimationFrame(apply);
      });
      const timer = window.setTimeout(apply, 120);
      const onScroll = () => patchAskSnapshot({ scrollTop: body.scrollTop });
      body.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(timer);
        body.removeEventListener('scroll', onScroll);
        patchAskSnapshot({ scrollTop: body.scrollTop });
      };
    }
    const onScroll = () => patchAskSnapshot({ scrollTop: body.scrollTop });
    body.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      body.removeEventListener('scroll', onScroll);
      patchAskSnapshot({ scrollTop: body.scrollTop });
    };
  }, [hidden]);

  useEffect(() => {
    if (hidden) return;
    const area = areaRef.current;
    area?.focus();
    if (initialQuery) area?.setSelectionRange(initialQuery.length, initialQuery.length);
  }, [initialQuery, hidden]);

  useEffect(() => {
    let alive = true;
    api
      .agentHealth()
      .then((data) => {
        if (alive) setHealth(data as Health);
      })
      .catch(() => {
        if (alive) setHealth({ enabled: site.features.agent, available: false, version: null, reason: '无法获取 Agent 状态', provider: 'pi' });
      });
    return () => {
      alive = false;
    };
  }, [site.features.agent]);

  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  // Auto-grow the textarea without layout thrash on every keystroke.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, 168)}px`;
  }, [question, hidden]);

  const close = useCallback(() => {
    // Hiding the dialog must not cancel the request: the answer is kept for the
    // next open. The explicit "取消" button still aborts.
    if (bodyRef.current) patchAskSnapshot({ scrollTop: bodyRef.current.scrollTop });
    onClose();
  }, [onClose]);

  const ask = useCallback(async () => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setEvents([]);
    setElapsed(0);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    patchAskSnapshot({ scrollTop: 0 });
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.ask(trimmed, controller.signal, event => {
        if (controller.signal.aborted) return;
        setEvents(prev => [...prev.filter(item => item.stage === 'tool' || item.stage !== event.stage), event]);
      });
      if (controller.signal.aborted) return;
      setResult(data);
      saveQuestion(trimmed);
      setRecent(loadQuestions());
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof ApiError ? err.message : '提问失败');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [question, busy, setBusy]);

  const cancel = () => {
    abortRef.current?.abort();
    setBusy(false);
  };

  const openHit = (hit: SearchHit) => {
    close();
    goToJump({ pid: hit.pid, anchor: hit.anchor }, `d/${hit.path.split('/').map(encodeURIComponent).join('/')}`);
  };

  const copyAnswer = async () => {
    if (!result?.answer) return;
    try {
      await navigator.clipboard.writeText(result.answer);
      toast('回答已复制', 'success');
    } catch {
      toast('复制失败', 'error');
    }
  };

  const unavailable = health && !health.available;
  const statusText = health === null ? '检查 Agent 状态…' : health.available ? `Agent 可用${health.version ? ` · v${health.version}` : ''}` : (health.reason ?? 'Agent 不可用');
  const canAsk = Boolean(site.features.agent) && Boolean(question.trim()) && !busy;

  return (
    <Dialog.Root open={!hidden} onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Popup variant="bare" className="ask-panel" initialFocus={areaRef}>
        <Dialog.Title className="mu-visually-hidden">向知识库提问</Dialog.Title>
        <header className="ask-head">
          <div className="ask-title">
            <span className="ask-icon">
              <SparklesIcon />
            </span>
            <div>
              <strong>向知识库提问</strong>
              <span className={`ask-status${health?.available ? ' on' : ''}`}>
                <span className="status-dot" aria-hidden="true" />
                {health?.available && health.provider ? health.provider + " · " : ""}{statusText}
              </span>
            </div>
          </div>
          <Button variant="ghost" icon={<CloseIcon />} onClick={close} aria-label="关闭提问面板" />
        </header>

        <div className="ask-input">
          <div className="text-field">
            <textarea
              ref={areaRef}
              value={question}
              rows={2}
              placeholder="向知识库提问"
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void ask();
                }
              }}
              aria-label="你的问题"
            />
            {question && <ClearInput label="清除问题" onClear={() => {
              setQuestion('');
              areaRef.current?.focus();
            }} />}
          </div>
          <div className="ask-controls">
            <span className="muted small">Enter 发送 · Shift+Enter 换行</span>
            <span className="spacer" />
            {busy ? (
              <Button variant="neutral" type="button" className="btn ghost small" onClick={cancel}>
                取消
              </Button>
            ) : (
              <Button icon={<SparklesIcon />} variant="primary" type="button" className="btn primary small" onClick={() => void ask()} disabled={!canAsk}>
                提问
              </Button>
            )}
          </div>
        </div>

        <div className="ask-body" ref={bodyRef}>
          {!site.features.agent && (
            <div className="notice warn">
              <AlertIcon />
              <div>
                <strong>智能检索未启用</strong>
                <p>服务端配置里 `agent.enabled` 为 false。普通搜索仍然可用。</p>
              </div>
            </div>
          )}

          {site.features.agent && unavailable && !result && (
            <div className="notice warn">
              <AlertIcon />
              <div>
                <strong>Agent 当前不可用</strong>
                <p>{health?.reason ?? '请检查服务器上的 Agent 和模型配置。'}</p>
                <p className="muted small">仍可用关键词搜索：</p>
                <Button icon={<SearchIcon />} variant="neutral" type="button" className="btn ghost small" onClick={() => onSearch(question.trim())}>
                  改用关键词搜索
                </Button>
              </div>
            </div>
          )}

          {error && <div className="notice error small">{error}</div>}

          {!result && !busy && !error && site.features.agent && !unavailable && (
            <div className="ask-idle">
              {recent.length > 0 ? (
                <>
                  <div className="ask-idle-title">最近提问</div>
                  <ul>
                    {recent.map((item) => (
                      <li key={item}>
                        <button type="button" onClick={() => setQuestion(item)}>
                          {item}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="muted">用自然语言描述问题，系统只在授权的知识空间里检索，并给出带出处的回答。</p>
              )}
              <p className="ask-hint muted small">点击回答中的数字可查看引用原文。</p>
            </div>
          )}

          {result && <AskResultView result={result} onOpenHit={openHit} onSearch={onSearch} onCopy={copyAnswer} onClose={close} />}
          {(busy || result || error) && <AskProgressView events={events} elapsed={elapsed} busy={busy} />}
        </div>

        <footer className="panel-foot">
          <span className="muted small">请以引用原文为准</span>
          <span className="spacer" />
          {site.features.search && (
            <button type="button" className="linkish" onClick={() => onSearch(question.trim())}>
              <SearchIcon /> 关键词搜索 <ArrowRight />
            </button>
          )}
        </footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
}

function AskResultView({
  result,
  onOpenHit,
  onSearch,
  onCopy,
  onClose,
}: {
  result: AskResult;
  onOpenHit: (hit: SearchHit) => void;
  onSearch: (keyword: string) => void;
  onCopy: () => void;
  onClose: () => void;
}) {
  const sources = useRef<HTMLElement>(null);
  const fallback = result.fallback;
  const cited = new Set(result.citations.map(doc => doc.path));
  const extra = result.usedDocuments.filter(doc => !cited.has(doc.path));
  const failed = result.status !== 'ok';
  const label = useMemo(() => statusLabel(result.status), [result.status]);

  return (
    <div className="ask-result">
      {failed && (
        <div className="notice warn small">
          <AlertIcon />
          <div>
            <strong>{label}</strong>
            <p>{result.message ?? '智能检索暂不可用，以下是普通搜索结果。'}</p>
            <Button icon={<SearchIcon />} variant="neutral" type="button" className="btn ghost small" onClick={() => onSearch(result.fallback?.query ?? '')}>
              改用关键词搜索
            </Button>
          </div>
        </div>
      )}

      {!failed && result.answer && (
        <section className="answer-block">
          <div className="answer-head">
            <span>回答</span>
            {result.cached && <span className="pill">缓存</span>}
            {result.took > 0 && <span className="muted small">{(result.took / 1000).toFixed(1)} 秒</span>}
            <span className="spacer" />
            {result.citations.length > 0 && (
              <button type="button" className="source-jump" onClick={() => {
                sources.current?.focus({ preventScroll: true });
                sources.current?.scrollIntoView({ block: 'start' });
              }}><BookOpen size={14} />{result.citations.length} 条引用</button>
            )}
            <button type="button" className="icon-btn" onClick={onCopy} aria-label="复制回答" title="复制回答">
              <CopyIcon />
            </button>
          </div>
          <AnswerText onClose={onClose} text={result.answer} citations={result.citations} />
        </section>
      )}

      {!failed && result.message && <div className="notice info small">{result.message}</div>}

      {result.citations.length > 0 && (
        <section ref={sources} tabIndex={-1} className="answer-block answer-sources" aria-label="引用来源">
          <div className="answer-head">引用来源</div>
          <ul className="cite-list">
            {result.citations.map((citation, index) => (
              <li key={`${citation.spaceId}:${citation.path}:${citation.anchor ?? ''}`}>
                <button type="button" onClick={() => { onClose(); goToJump({ pid: null, anchor: citation.anchor }, citation.url); }}>
                  <span className="cite-title">
                    <span className="cite-index">{index + 1}</span>
                    {citation.title}
                  </span>
                  <span className="cite-path">
                    {(citation.anchor !== citation.title && citation.anchor) || citation.path.split('/').slice(0, -1).join(' / ') || citation.spaceName}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {extra.length > 0 && (
        <details className="answer-evidence">
          <summary>其他参考文档 · {extra.length}</summary>
          <ul className="used-list">
            {extra.map((doc) => (
              <li key={`${doc.spaceId}:${doc.path}`}>
                <button type="button" onClick={() => { onClose(); goToJump({ pid: null, anchor: null }, doc.url); }}>
                  {doc.title}
                  <ArrowRight />
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {fallback && fallback.hits.length > 0 && (
        <section className="answer-block">
          <div className="answer-head">普通搜索结果（{fallback.total}）</div>
          <ul className="search-results compact">
            {fallback.hits.slice(0, 8).map((hit) => (
              <li key={`${hit.spaceId}:${hit.path}:${hit.pid ?? ''}`}>
                <button type="button" onClick={() => onOpenHit(hit)}>
                  <div className="hit-head">
                    <span className="hit-title">{hit.title}</span>
                    <span className="hit-space">{hit.spaceName}</span>
                  </div>
                  <div className="hit-snippet" dangerouslySetInnerHTML={{ __html: hit.snippet.replace(/<(?!\/?mark>)[^>]*>/g, '') }} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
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
