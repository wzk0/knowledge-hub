import { Fragment, useMemo, type ReactNode } from 'react';
import type { Citation } from '../lib/types';
import { goToJump } from '../lib/jump';

interface Props {
  text: string;
  citations: Citation[];
}

type Kind = 'paragraph' | 'heading' | 'fact' | 'inference' | 'missing' | 'code' | 'table' | 'list' | 'quote' | 'hr';

interface Piece {
  kind: Kind;
  content?: string;
  lang?: string;
  header?: string[];
  rows?: string[][];
  ordered?: boolean;
  items?: string[];
}

const CITE_RE = /\[来源[:：]\s*([^\]\n]+?)\s*\]/g;
const SECTION_LABELS = [
  '结论',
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
  fact: /^\s*(?:[-*]\s*)?(?:事实|文档事实)\s*[:：]\s*/,
  inference: /^\s*(?:[-*]\s*)?推断\s*[:：]\s*/,
  missing: /^\s*(?:[-*]\s*)?(?:缺失|知识库未记录)\s*[:：]\s*/,
};

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const LIST_ITEM = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;

/**
 * Renders an agent answer as a small, safe Markdown subset:
 * headings, lists, tables, blockquotes, fenced code, bold and inline code.
 * Raw HTML in the answer is never interpreted.
 */
export default function AnswerText({ text, citations }: Props) {
  const pieces = useMemo(() => parse(text), [text]);
  const byPath = useMemo(() => {
    const map = new Map<string, Citation>();
    for (const citation of citations) {
      map.set(citation.path, citation);
      map.set(`${citation.path}#${citation.anchor ?? ''}`, citation);
    }
    return map;
  }, [citations]);

  const citeNumbers = useMemo(() => {
    const map = new Map<string, number>();
    citations.forEach((citation, index) => {
      map.set(`${citation.path}#${citation.anchor ?? ''}`, index + 1);
      if (!map.has(citation.path)) map.set(citation.path, index + 1);
    });
    return map;
  }, [citations]);

  const openCitation = (raw: string) => {
    const [path, anchor] = raw.split('#');
    const key = anchor ? `${path ?? ''}#${anchor}` : (path ?? '');
    const citation = byPath.get(key) ?? byPath.get(path ?? '');
    if (citation) goToJump({ pid: null, anchor: citation.anchor }, citation.url);
  };

  const renderWithCites = (content: string) => renderInline(content, openCitation, citeNumbers);

  const { steps, tables, conclusion, others, missing, evidence, intro } = useMemo(() => group(pieces), [pieces]);

  return (
    <div className="answer-text">
      {steps.length > 0 ? (
        steps.map((section, index) => (
          <section key={`steps-${index}`} className="answer-steps-wrap">
            <div className="answer-section-head">{section.label || '处理步骤'}</div>
            {renderPieces(section.pieces, renderWithCites, 'steps')}
          </section>
        ))
      ) : (
        <>
          {intro.length > 0 && renderPieces(intro, renderWithCites, 'body')}
          {conclusion && (
            <section className="answer-block-inline">
              <div className="answer-section-head">结论</div>
              {renderPieces(conclusion.pieces, renderWithCites, 'body')}
            </section>
          )}
        </>
      )}

      {tables.length > 0 && <section className="answer-tables">{renderPieces(tables, renderWithCites, 'body')}</section>}

      {steps.length > 0 && conclusion && (
        <section className="answer-block-inline">
          <div className="answer-section-head">结论</div>
          {renderPieces(conclusion.pieces, renderWithCites, 'body')}
        </section>
      )}

      {others.map((section, index) => (
        <section key={`other-${index}`} className="answer-block-inline">
          {section.label && <div className="answer-section-head">{section.label}</div>}
          {renderPieces(section.pieces, renderWithCites, 'body')}
        </section>
      ))}

      {missing.length > 0 && (
        <details className="answer-evidence answer-missing">
          <summary>知识库未记录 / 待确认（{missing.reduce((n, section) => n + section.pieces.filter((p) => p.kind === 'list').reduce((m, p) => m + (p.items?.length ?? 0), 0), 0) || missing.length}）</summary>
          <div className="answer-missing-body">
            {missing.map((section, index) => (
              <div key={`missing-${index}`}>{renderPieces(section.pieces, renderWithCites, 'body')}</div>
            ))}
          </div>
        </details>
      )}

      {evidence.length > 0 && (
        <details className="answer-evidence">
          <summary>依据与出处（{citationCount(evidence)}）</summary>
          {evidence.map((section, index) => (
            <div key={`evidence-${index}`}>
              {renderPieces(section.pieces, renderWithCites, 'evidence')}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

interface Section {
  label: string;
  kind: 'steps' | 'conclusion' | 'evidence' | 'missing' | 'other';
  pieces: Piece[];
}

function group(pieces: Piece[]): {
  steps: Section[];
  tables: Piece[];
  conclusion: Section | null;
  others: Section[];
  missing: Section[];
  evidence: Section[];
  intro: Piece[];
} {
  const sections: Section[] = [];
  let current: Section | null = null;
  const intro: Piece[] = [];

  for (const piece of pieces) {
    if (piece.kind === 'heading') {
      current = { label: piece.content ?? '', kind: kindOf(piece.content ?? ''), pieces: [] };
      sections.push(current);
      continue;
    }
    if (current) current.pieces.push(piece);
    else intro.push(piece);
  }

  // A leading list without a heading is a procedure, not prose.
  if (sections.length === 0 && intro.some((piece) => piece.kind === 'list' && piece.ordered)) {
    sections.push({ label: '处理步骤', kind: 'steps', pieces: intro.splice(0, intro.length) });
  }

  const tables: Piece[] = [];
  const stripTables = (list: Piece[]) => {
    const kept: Piece[] = [];
    for (const piece of list) {
      if (piece.kind === 'table') tables.push(piece);
      else kept.push(piece);
    }
    return kept;
  };
  for (const section of sections) section.pieces = stripTables(section.pieces);
  const introKept = stripTables(intro);

  const steps: Section[] = [];
  const conclusion: Section[] = [];
  const others: Section[] = [];
  const missing: Section[] = [];
  const evidence: Section[] = [];
  for (const section of sections) {
    if (section.kind === 'steps' && section.pieces.length > 0) {
      // The action card holds only the procedure itself. Prose under the same
      // label, and list items that are really notes (注意/说明/适用范围…), move
      // below the conclusion so the steps stay a clean numbered list.
      const procedural: Piece[] = [];
      const notes: Piece[] = [];
      for (const piece of section.pieces) {
        if (piece.kind === 'code') {
          procedural.push(piece);
          continue;
        }
        if (piece.kind === 'list') {
          const stepItems: string[] = [];
          const noteItems: string[] = [];
          for (const item of piece.items ?? []) {
            if (/^(注意|说明|适用范围|提示|备注|警告)\s*[:：]/.test(item)) noteItems.push(item);
            else stepItems.push(item);
          }
          if (stepItems.length > 0) procedural.push({ ...piece, items: stepItems });
          if (noteItems.length > 0) notes.push({ kind: 'list', ordered: false, items: noteItems });
          continue;
        }
        notes.push(piece);
      }
      if (procedural.length > 0) steps.push({ ...section, pieces: procedural });
      if (notes.length > 0) others.push({ label: '说明', kind: 'other', pieces: notes });
      continue;
    }
    if (section.kind === 'conclusion') conclusion.push(section);
    else if (section.kind === 'missing') missing.push(section);
    else if (section.kind === 'evidence') evidence.push(section);
    else if (section.pieces.length > 0) others.push(section);
  }
  return {
    steps,
    tables,
    conclusion: conclusion[0] ?? null,
    others,
    missing,
    evidence,
    intro: introKept,
  };
}

function kindOf(label: string): Section['kind'] {
  if (/步骤|流程|排查|处理|操作/.test(label)) return 'steps';
  if (/结论|回答|答复/.test(label)) return 'conclusion';
  if (/依据|来源|出处|证据|引用/.test(label)) return 'evidence';
  if (/缺失|未记录|待确认|未覆盖/.test(label)) return 'missing';
  return 'other';
}

function citationCount(sections: Section[]): string {
  let n = 0;
  for (const section of sections) {
    for (const piece of section.pieces) {
      const content = piece.content ?? '';
      n += (content.match(/\[来源[:：]/g) ?? []).length;
    }
  }
  return n > 0 ? `${n} 条` : '查看';
}

function renderPieces(pieces: Piece[], render: (content: string) => ReactNode, variant: 'steps' | 'body' | 'evidence') {
  return pieces.map((piece, index) => {
    switch (piece.kind) {
      case 'code':
        return (
          <pre key={index} className="answer-code">
            <code>{piece.content}</code>
          </pre>
        );
      case 'table':
        return <AnswerTable key={index} piece={piece} render={render} />;
      case 'list': {
        const items = (piece.items ?? []).map((item, i) => (
          <li key={i}>{render(item)}</li>
        ));
        const className = piece.ordered && variant === 'steps' ? 'answer-steps' : 'answer-list';
        return piece.ordered ? (
          <ol key={index} className={className}>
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
      case 'fact':
      case 'inference':
      case 'missing':
        return (
          <p key={index} className={`answer-line answer-line--${piece.kind}`}>
            <span className="answer-badge">{piece.kind === 'fact' ? '事实' : piece.kind === 'inference' ? '推断' : '缺失'}</span>
            <span>{render(piece.content ?? '')}</span>
          </p>
        );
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
    <div className="answer-table-wrap">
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

function renderInline(content: string, onCite: (raw: string) => void, numbers: Map<string, number>): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of content.matchAll(CITE_RE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(<Fragment key={`t${last}`}>{renderEmphasis(content.slice(last, index))}</Fragment>);
    const raw = (match[1] ?? '').trim();
    const [path, anchor] = raw.split('#');
    const number = numbers.get(anchor ? `${path ?? ''}#${anchor}` : (path ?? '')) ?? numbers.get(path ?? '');
    if (number !== undefined) {
      nodes.push(
        <button key={`c${index}`} type="button" className="cite-ref" onClick={() => onCite(raw)} title={raw} aria-label={`出处 ${number}: ${raw}`}>
          {number}
        </button>,
      );
    }
    last = index + match[0].length;
  }
  if (last < content.length) nodes.push(<Fragment key={`t${last}`}>{renderEmphasis(content.slice(last))}</Fragment>);
  return nodes.length > 0 ? nodes : content;
}

/** Minimal inline formatting: **bold** and `code`. Never interprets HTML. */
function renderEmphasis(text: string): ReactNode {
  if (!text) return text;
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).filter(Boolean);
  return tokens.map((token, index) => {
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('`') && token.endsWith('`')) return <code key={index}>{token.slice(1, -1)}</code>;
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
    if (SECTION_LABELS.includes(plainLabel)) {
      flush();
      pieces.push({ kind: 'heading', content: plainLabel });
      i += 1;
      continue;
    }

    // 事实 / 推断 / 缺失
    if (LABEL_RE.fact.test(trimmed)) {
      flush();
      pieces.push({ kind: 'fact', content: trimmed.replace(LABEL_RE.fact, '') });
      i += 1;
      continue;
    }
    if (LABEL_RE.inference.test(trimmed)) {
      flush();
      pieces.push({ kind: 'inference', content: trimmed.replace(LABEL_RE.inference, '') });
      i += 1;
      continue;
    }
    if (LABEL_RE.missing.test(trimmed)) {
      flush();
      pieces.push({ kind: 'missing', content: trimmed.replace(LABEL_RE.missing, '') });
      i += 1;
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
      const ordered = Boolean(LIST_ITEM.exec(line)?.[2]);
      const items: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const match = LIST_ITEM.exec(current);
        if (!match) break;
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
      }
      pieces.push({ kind: 'list', ordered, items });
      continue;
    }

    buffer.push(line);
    i += 1;
  }
  flush();
  return pieces;
}
