import { BookOpen, FileSearch, Folder, ListTree, Network, Search, Sparkles } from 'lucide-react';
import type { AskProgress, ToolStep } from '../lib/types';

const tools = {
  list: [Folder, '浏览目录', '项'],
  search: [Search, '全文搜索', '篇'],
  metadata: [FileSearch, '筛选元数据', '篇'],
  outline: [ListTree, '查看提纲', '节'],
  related: [Network, '查找关联', '篇'],
  read: [BookOpen, '阅读原文', '字'],
} as const;

function Steps({ steps, live = false }: { steps: ToolStep[]; live?: boolean }) {
  return (
    <ol className="retrieval-steps" aria-label="检索记录">
      {(live ? steps.slice().reverse() : steps).map((step, index) => {
        const [Icon, label, unit] = tools[step.tool];
        const target = step.target || (step.tool === 'list' ? '根目录' : '全部文档');
        return (
          <li key={live ? steps.length - index - 1 : index} data-tool={step.tool}>
            <Icon size={16} />
            <div>
              <div className="step-label">{step.round ? `第 ${step.round} 轮` : '本地预检索'} · {label} <code>{step.tool}</code></div>
              {!step.blocked && <strong>{step.title || target}</strong>}
              {step.query && <div className="step-path">定位「{step.query}」</div>}
              {step.title && <div className="step-path">{step.target}</div>}
            </div>
            <span>{step.blocked ? '未执行' : `${step.count} ${unit}`}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default function AskProgressView({ events, elapsed, busy }: { events: AskProgress[]; elapsed: number; busy: boolean }) {
  const steps = events.filter((event): event is ToolStep => event.stage === 'tool');
  if (!busy) {
    if (!steps.length) return null;
    return (
      <details className="retrieval-log">
        <summary>检索记录 · {steps.length} 步</summary>
        <Steps steps={steps} />
      </details>
    );
  }
  const current = events.at(-1);
  const status = current?.stage === 'verifying' ? '正在核对引用'
    : current?.stage === 'writing' ? `正在生成回答 · ${current.characters} 字`
    : current?.stage === 'generating' ? `正在整理 ${current.count} 篇原文`
    : current?.stage === 'queued' ? '正在排队'
    : current?.stage === 'tool' && !current.round ? '正在检索本地资料'
    : current && 'round' in current ? `第 ${current.round} 轮 · ${current.stage === 'planning' ? '正在分析检索线索' : '正在核对资料'}`
    : '正在连接知识库';

  return (
    <section className="ask-progress" aria-label="问答进度">
      <div className="progress-title">
        <Sparkles size={17} /><strong>{status}</strong>
        <span className="spacer" /><time>{elapsed} 秒</time>
      </div>
      <div className="progress-track" />
      {current?.stage === 'writing' && current.preview &&
        <div className="answer-preview">{current.preview}</div>}
      <Steps steps={steps} live />
      <p>关闭面板后仍会继续回答。右上角的星光恢复原色时，即可查看结果。</p>
    </section>
  );
}
