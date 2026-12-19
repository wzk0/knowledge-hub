import { ArrowLeft, Folder, Tags } from 'lucide-react';
import { useEffect, useState } from 'react';
import DocCards from '../components/DocCards';
import { TopicLink } from '../components/TopicLinks';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import type { Topic, TopicsResponse } from '../lib/types';

export default function Topics({ topic }: { topic?: Topic }) {
  const [data, setData] = useState<TopicsResponse>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.topics(topic).then(result => { if (active) setData(result); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [topic]);

  const groups = data && [
    { kind: 'category', title: '分类', items: data.categories },
    { kind: 'tag', title: '标签', items: data.tags.map(({ tag, count }) => ({ name: tag, count })) },
  ] as const;
  return (
    <div className="page topics">
      {topic && <button className="topics-back" onClick={() => navigate('topics')}><ArrowLeft size={15} />全部标签与分类</button>}
      <header className="topics-title">
        {topic?.kind === 'category' ? <Folder size={20} /> : <Tags size={20} />}
        <h1 className="mu-heading">{topic ? (topic.kind === 'tag' ? '#' : '') + topic.name : '标签与分类'}</h1>
        {topic && data && <span className="muted small">{data.docs.length} 篇文档</span>}
      </header>
      {error ? <div className="notice error">{error}</div> : !data ? <p role="status">正在加载…</p> :
        topic ? (data.docs.length ? <DocCards docs={data.docs} /> : <p className="muted">当前没有对应的文档。</p>) :
        groups?.map(group => (
          <section key={group.kind} className="section">
            <div className="section-head"><h2>{group.title}</h2><span className="muted small">{group.items.length} 个</span></div>
            <div className="tag-cloud">
              {group.items.map(item => (
                <TopicLink key={item.name} kind={group.kind} name={item.name} className="tag-chip">
                  {group.kind === 'category' ? <Folder size={15} /> : null}
                  <span>{group.kind === 'tag' ? '#' : ''}{item.name}</span>
                  <span className="tag-count">{item.count}</span>
                </TopicLink>
              ))}
              {!group.items.length && <p className="muted small">暂无{group.title}</p>}
            </div>
          </section>
        ))}
    </div>
  );
}
