import { Check, FileText, Folder, Search, Sparkles, LoaderCircle } from 'lucide-react';
import type { AskProgress } from '../lib/types';

export default function AskProgressView({ events, elapsed }: { events: AskProgress[]; elapsed: number }) {
  const reading = events.find(event => event.stage === 'reading');
  const context = events.find(event => event.stage === 'generating');
  const current = events.at(-1);
  const tools = events.filter(event => event.stage === 'tool');
  const status = current?.stage === 'verifying' ? '正在核对引用'
    : current?.stage === 'writing' ? `正在生成回答 · 已生成 ${current.characters} 字`
    : current?.stage === 'tool' ? `Pi 正在调用 ${current.tool}`
    : context ? 'Pi 正在整理回答'
    : reading ? '正在提取相关段落'
    : current?.stage === 'queued' ? '正在排队'
    : current?.stage === 'searching' ? '正在检索全文索引' : '正在连接知识库';

  return (
    <section className="ask-progress" aria-label="问答进度">
      <div className="progress-title">
        <Sparkles size={17} />
        <strong>{status}</strong>
        <span className="spacer" />
        <time>{elapsed} 秒</time>
      </div>
      <div className="progress-track" />
      <div className="progress-step">
        <Search size={16} />全文检索
        {reading && <><span>命中 {reading.total} 篇</span><Check size={15} /></>}
      </div>
      {context && <>
        <div className="progress-step"><FileText size={16} />提取段落<span>已选用 {context.count} 篇</span><Check size={15} /></div>
        <ul className="progress-docs">
          {context.documents.map((doc, i) => (
            <li key={i} title={doc.title}>
              <Folder size={14} /><span>{doc.directory || '根目录'}</span><strong>{doc.title}</strong>
            </li>
          ))}
        </ul>
        {tools.length > 0 && <div className="progress-step">已调用 {tools.map(item => item.tool).join('、')}</div>}
        <div className="progress-step"><LoaderCircle className="progress-spin" size={16} />{current?.stage === 'verifying' ? '检查出处' : '生成回答'}</div>
      </>}
      <p>关闭面板后仍会继续回答。右上角的星光恢复原色时，即可查看结果。</p>
    </section>
  );
}
