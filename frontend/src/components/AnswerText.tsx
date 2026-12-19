import { CircleCheck, CircleHelp, Lightbulb, ListOrdered, Table2, TriangleAlert, Waypoints } from 'lucide-react';
import { Fragment, useMemo, useRef, useLayoutEffect, type ReactNode } from 'react';
import { enhanceMedia } from '../lib/docEnhance';
import { useSite } from '../lib/app-context';
import type { Citation } from '../lib/types';
import { goToJump } from '../lib/jump';

interface Props {
  onClose: () => void;
  text: string;
  citations: Citation[];
}

type Kind = 'tip' | 'warning' | 'paragraph' | 'heading' | 'fact' | 'inference' | 'missing' | 'code' | 'table' | 'list' | 'quote' | 'hr';

interface Piece {
  kind: Kind;
  content?: string;
  lang?: string;
  header?: string[];
  rows?: string[][];
  ordered?: boolean;
  start?: number;
  items?: string[];
}

const CITE_RE = /\[来源[:：]\s*([^\]\n]+?)\s*\]/g;
const SECTION_LABELS = [
  '结论',
  '依据与出处',
  '操作步骤',
  '待确认',
  '依据',
  '排查步骤',
  '处理步骤',
  '注意事项',
  '知识库未记录',
  '相关文档',
  '来源',
  '判断依据',
  '解决方案',
  '现象',
];

const LABEL_RE = {
  warning: /^(?:注意(?:事项)?|风险(?:提示)?|警告|重要)\s*[:：]\s*/,
  tip: /^(?:提示|小贴士|建议|技巧)\s*[:：]\s*/,
  fact: /^\s*(?:[-*]\s*)?(?:事实|文档事实)\s*[:：]\s*/,
  inference: /^\s*(?:[-*]\s*)?推断\s*[:：]\s*/,
  missing: /^\s*(?:[-*]\s*)?(?:缺失|知识库未记录)\s*[:：]\s*/,
};

const callouts = {
  tip: [Lightbulb, '提示'],
  warning: [TriangleAlert, '注意'],
  fact: [CircleCheck, '事实'],
  inference: [Waypoints, '推断'],
  missing: [CircleHelp, '缺失'],
} as const;

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const LIST_ITEM = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;

/**
 * Renders an agent answer as a small, safe Markdown subset:
 * headings, lists, tables, blockquotes, fenced code, bold and inline code.
 * Raw HTML in the answer is never interpreted.
 */
export default function AnswerText({ text, citations, onClose }: Props) {
  const { markdown } = useSite();
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => enhanceMedia(root.current!, markdown.mermaid), [text, markdown.mermaid]);
  const sections = useMemo(() => group(parse(text)), [text]);
  const numbers = useMemo(() => {
    const map = new Map<string, number>();
    citations.forEach((citation, index) => {
      for (const path of [citation.path, `${citation.spaceId}/${citation.path}`]) {
        map.set(`${path}#${citation.anchor ?? ''}`, index + 1);
        if (!map.has(path)) map.set(path, index + 1);
      }
    });
    return map;
  }, [citations]);

  const openCitation = (number: number) => {
    const citation = citations[number - 1];
    if (!citation) return;
    onClose();
    goToJump({ pid: null, anchor: citation.anchor }, citation.url);
  };
  const inline = (content: string) => renderInline(content, openCitation, numbers);

  return (
    <div key={text} ref={root} className="answer-text">
      {sections.map(({ label, kind, pieces }, index) => {
        const body = renderPieces(pieces, inline, kind === 'evidence' ? 'evidence' : 'body');
        if (kind === 'evidence' || kind === 'missing') {
          return (
            <details key={index} className={`answer-evidence answer-${kind}`} open={sections.length === 1}>
              <summary>{kind === 'missing' ? '待确认' : '查看依据'}</summary>
              {body}
            </details>
          );
        }
        const Icon = pieces.some(p => p.ordered) ? ListOrdered
          : pieces.some(p => p.kind === 'table') ? Table2 : null;
        return (
          <section key={index} className={kind === 'conclusion' ? 'answer-conclusion' : 'answer-part'}>
            {label && kind !== 'conclusion' && <h3 className="answer-section-head">
              {Icon && <Icon size={17} aria-hidden />}<span>{inline(label)}</span>
            </h3>}
            {body}
          </section>
        );
      })}
    </div>
  );
}

interface Section {
  label: string;
  kind: 'conclusion' | 'evidence' | 'missing' | 'body';
  pieces: Piece[];
}

// Keep a heading with its paragraphs, table and lists. Only move whole sections.
function group(pieces: Piece[]): Section[] {
  const sections: Section[] = [];
  let current: Section = { label: '', kind: 'body', pieces: [] };
  for (const piece of pieces) {
    if (piece.kind !== 'heading') {
      current.pieces.push(piece);
      continue;
    }
    if (current.pieces.length) sections.push(current);
    const label = piece.content || '';
    const kind = /^(结论|回答|答复)$/.test(label) ? 'conclusion'
      : /^(依据|来源|出处|证据|引用|依据与出处|判断依据)$/.test(label) ? 'evidence'
      : /^(缺失|知识库未记录|待确认|未覆盖)$/.test(label) ? 'missing' : 'body';
    current = { label, kind, pieces: [] };
  }
  if (current.pieces.length) sections.push(current);
  const rank = { conclusion: 0, body: 1, missing: 2, evidence: 3 };
  sections.sort((a, b) => rank[a.kind] - rank[b.kind]);
  const first = sections[0];
  // Highlight only the lead, keeping long lists and media outside the summary.
  if (first && (first.kind === 'conclusion' || !first.label) && first.pieces[0]?.kind === 'paragraph') {
    const rest = first.pieces.splice(1);
    first.kind = 'conclusion';
    if (rest.length) sections.splice(1, 0, { label: '', kind: 'body', pieces: rest });
  }
  return sections;
}

function renderPieces(pieces: Piece[], render: (content: string) => ReactNode, variant: 'body' | 'evidence') {
  return pieces.map((piece, index) => {
    switch (piece.kind) {
      case 'code': {
        const source = piece.content?.trim() ?? '';
        if (/^(mermaid|mindmap)$/i.test(piece.lang ?? '') && /^(flowchart|graph|mindmap)\b/i.test(source)
          && source.length <= 8000 && !/%%\{|\bclick\s|<\/?[a-z]|(?:href|url)\s*[:(]|@\{/i.test(source)) {
          return <div key={index} className="mermaid-block" data-mermaid="" data-source={source}>
            <pre className="mermaid-fallback answer-code">{source}</pre>
          </div>;
        }
        return (
          <pre key={index} className="answer-code">
            <code>{piece.content}</code>
          </pre>
        );
      }
      case 'table':
        return <AnswerTable key={index} piece={piece} render={render} />;
      case 'list': {
        const items = (piece.items ?? []).map((item, i) => {
          // Only split off an explicit action title, never emphasis inside a sentence.
          const action = piece.ordered && /^\*\*([^*\n]{1,32}?)\*\*(?:\s*[:：。—]\s*|\s+)(.+)$/s.exec(item);
          return (
            <li key={i}>
              {action ? <>
                <strong className="step-action">{render(action[1]!.replace(/[：:]$/, ''))}</strong>
                <div className="step-description">{render(action[2]!)}</div>
              </> : render(item)}
            </li>
          );
        });
        return piece.ordered ? (
          <ol key={index} start={piece.start} className="answer-steps">
            {items}
          </ol>
        ) : (
          <ul key={index} className="answer-list">
            {items}
          </ul>
        );
      }
      case 'quote':
        return (
          <blockquote key={index} className="answer-quote">
            {render(piece.content ?? '')}
          </blockquote>
        );
      case 'hr':
        return <hr key={index} className="answer-hr" />;
      case 'heading':
        return (
          <p key={index} className="answer-section">
            {piece.content}
          </p>
        );
      case 'tip':
      case 'warning':
      case 'fact':
      case 'inference':
      case 'missing': {
        const [Icon, title] = callouts[piece.kind];
        return (
          <aside key={index} className="answer-note">
            <Icon size={16} aria-hidden />
            <div><strong>{title}</strong> {render(piece.content ?? '')}</div>
          </aside>
        );
      }
      default:
        return (
          <p key={index} className={variant === 'evidence' ? 'answer-line answer-line--muted' : 'answer-line'}>
            {(piece.content ?? '').split('\n').map((line, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {render(line)}
              </Fragment>
            ))}
          </p>
        );
    }
  });
}

function AnswerTable({ piece, render }: { piece: Piece; render: (content: string) => ReactNode }) {
  return (
    <div className="table-wrap answer-table-wrap">
      <table className="answer-table">
        {piece.header && piece.header.length > 0 && (
          <thead>
            <tr>
              {piece.header.map((cell, i) => (
                <th key={i}>{render(cell)}</th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {(piece.rows ?? []).map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c}>{render(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function renderInline(content: string, onCite: (number: number) => void, numbers: Map<string, number>): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of content.matchAll(CITE_RE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(<Fragment key={`t${last}`}>{renderEmphasis(content.slice(last, index))}</Fragment>);
    const raw = (match[1] ?? '').trim().replace(/^`|`$/g, '').replace(/^\.\//, '');
    const [path, anchor] = raw.split('#');
    const number = numbers.get(anchor ? `${path ?? ''}#${anchor}` : (path ?? '')) ?? numbers.get(path ?? '');
    last = index + match[0].length;
    if (number !== undefined) {
      const punctuation = /^[。！？，；、：,.!?]/.exec(content.slice(last))?.[0] ?? '';
      last += punctuation.length;
      nodes.push(
        <span className="cite-unit" key={`c${index}`}>
          <button type="button" className="cite-ref" onClick={() => onCite(number)} title={raw} aria-label={`出处 ${number}: ${raw}`}>
            {number}
          </button>{punctuation}
        </span>,
      );
    }
  }
  if (last < content.length) nodes.push(<Fragment key={`t${last}`}>{renderEmphasis(content.slice(last))}</Fragment>);
  return nodes;
}

/** Minimal inline formatting: **bold** and `code`. Never interprets HTML. */
function renderEmphasis(text: string): ReactNode {
  if (!text) return text;
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).filter(Boolean);
  return tokens.map((token, index) => {
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('`') && token.endsWith('`')) {
      const value = token.slice(1, -1);
      return /^(Ctrl|Shift|Alt|Cmd|⌘|⌥|Enter|Esc)(?:\s*\+|$)/i.test(value)
        ? <kbd key={index}>{value}</kbd> : <code key={index}>{value}</code>;
    }
    return <Fragment key={index}>{token}</Fragment>;
  });
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parse(text: string): Piece[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const pieces: Piece[] = [];
  let buffer: string[] = [];
  let i = 0;

  const flush = () => {
    const content = buffer.join('\n').trim();
    buffer = [];
    if (!content) return;
    pieces.push({ kind: 'paragraph', content });
  };

  while (i < lines.length) {
    const raw = lines[i] ?? '';
    const line = raw.replace(/\s+$/, '');
    const trimmed = line.trim();

    // fenced code
    if (trimmed.startsWith('```')) {
      flush();
      const lang = trimmed.slice(3).trim();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith('```')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      pieces.push({ kind: 'code', content: body.join('\n'), lang });
      continue;
    }

    // tables: a header row followed by a separator row
    if (isTableRow(line) && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      flush();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i] ?? '')) {
        rows.push(splitRow(lines[i] ?? ''));
        i += 1;
      }
      pieces.push({ kind: 'table', header, rows });
      continue;
    }

    if (!trimmed) {
      flush();
      i += 1;
      continue;
    }

    // section labels (结论 / 依据 / 排查步骤 …)
    const plainLabel = trimmed.replace(/^#{1,4}\s+/, '').replace(/^\*\*|\*\*$/g, '').replace(/[:：]\s*$/, '');
    const lead = /^(?:\*\*)?结论(?:\*\*)?[:：](?:\*\*)?\s*(.+)$/.exec(trimmed);
    if (lead) {
      flush();
      pieces.push({ kind: 'heading', content: '结论' }, { kind: 'paragraph', content: lead[1] });
      i += 1;
      continue;
    }
    if (SECTION_LABELS.includes(plainLabel) || /^\*\*[^*]+\*\*[:：]?$/.test(trimmed)) {
      flush();
      pieces.push({ kind: 'heading', content: plainLabel });
      i += 1;
      continue;
    }

    // Normalize bold labels and common Markdown alert syntax without touching the body.
    const note = trimmed.replace(/^>\s*/, '').replace(/^[-*]\s+/, '')
      .replace(/^\*\*([^*]+?)\*\*([:：]?)/, (label, name, suffix) => suffix || /[:：]$/.test(name) ? name + suffix : label)
      .replace(/^\[!(TIP|NOTE|IMPORTANT|WARNING|CAUTION)\]/i, (_, kind) =>
        /tip|note/i.test(kind) ? '提示：' : '注意：');
    const noteKind = (Object.keys(LABEL_RE) as (keyof typeof LABEL_RE)[]).find(kind => LABEL_RE[kind].test(note));
    if (noteKind) {
      flush();
      let content = note.replace(LABEL_RE[noteKind], '');
      i += 1;
      if (trimmed.startsWith('>')) {
        while (i < lines.length && /^\s*>/.test(lines[i]!)) content += '\n' + lines[i++]!.replace(/^\s*>\s?/, '');
      }
      pieces.push({ kind: noteKind, content: content.trim() });
      continue;
    }

    // a short standalone line directly above a table/list is a subheading
    // (models often write "角色分工" without Markdown heading syntax)
    if (!/[。！？；，、,]$/.test(trimmed) && trimmed.length <= 30 && !/^[#>*|\d]/.test(trimmed) && !LIST_ITEM.test(line)) {
      let j = i + 1;
      while (j < lines.length && !(lines[j] ?? '').trim()) j += 1;
      const next = (lines[j] ?? '').trim();
      if (next && (isTableRow(next) || LIST_ITEM.test(next))) {
        flush();
        pieces.push({ kind: 'heading', content: trimmed.replace(/[:：]\s*$/, '') });
        i += 1;
        continue;
      }
    }

    // headings
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      pieces.push({ kind: 'heading', content: heading[2] ?? '' });
      i += 1;
      continue;
    }

    // horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      flush();
      pieces.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // blockquote
    if (trimmed.startsWith('>')) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quote.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      pieces.push({ kind: 'quote', content: quote.join('\n') });
      continue;
    }

    // lists
    if (LIST_ITEM.test(line)) {
      flush();
      const start = LIST_ITEM.exec(line)?.[2];
      const ordered = Boolean(start);
      const items: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const match = LIST_ITEM.exec(current);
        if (!match || Boolean(match[2]) !== ordered || Object.values(LABEL_RE).some(re => re.test(current))) break;
        let item = match[3] ?? '';
        i += 1;
        // continuation lines (indented, not a new item)
        while (i < lines.length) {
          const next = lines[i] ?? '';
          if (!next.trim()) break;
          if (LIST_ITEM.test(next)) break;
          if (!/^\s{2,}\S/.test(next)) break;
          item += `\n${next.trim()}`;
          i += 1;
        }
        items.push(item);
        while (i < lines.length && !lines[i]?.trim()) i += 1;
      }
      pieces.push({ kind: 'list', ordered, start: ordered ? Number(start) : undefined, items });
      continue;
    }

    buffer.push(line);
    i += 1;
  }
  flush();
  return pieces;
}
