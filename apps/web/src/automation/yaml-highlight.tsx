import { parseYaml } from '@netforge/engine/pure';
import { lineStarts, type PySyntaxMark } from './py-highlight';
import type { TextEdit } from './CodeEditor';

/** Syntax diagnostics use the same parser as the playbook runner. Module validation runs with the inventory. */
export function yamlSyntaxMarks(source: string): readonly PySyntaxMark[] {
  const parsed = parseYaml(source);
  if (parsed.ok) return [];
  const { line, column, message } = parsed.error;
  const offset = (lineStarts(source)[line - 1] ?? source.length) + column - 1;
  const from = Math.max(0, Math.min(offset, source.length - 1));
  return [{ type: 'SyntaxError', line, column, message, text: `Line ${line}, column ${column}: ${message}`, from, to: Math.min(source.length, from + 1) }];
}

/** A decorative lexer; every character is retained and rendered as text, including malformed YAML. */
export function YamlHighlight({ source, marks = [] }: { source: string; marks?: readonly PySyntaxMark[] }) {
  const tokens = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|#[^\r\n]*|[A-Za-z_][\w.-]*(?=\s*:)|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b|[{}\[\]:,]|-(?=\s)/g;
  const spans: { from: number; to: number; cls: string }[] = [];
  let at = 0;
  for (const match of source.matchAll(tokens)) {
    const start = match.index;
    if (start > at) spans.push({ from: at, to: start, cls: 'text' });
    const token = match[0];
    const cls = token.startsWith('#') ? 'comment' : /^["']/.test(token) ? 'string' : /^(true|false|null)$/.test(token) ? 'keyword' : /^-?\d/.test(token) ? 'number' : /^[A-Za-z_]/.test(token) ? 'name' : 'op';
    at = start + token.length;
    spans.push({ from: start, to: at, cls });
  }
  if (at < source.length) spans.push({ from: at, to: source.length, cls: 'text' });
  return <>{spans.map((span) => <span key={span.from} className={`py-${span.cls}${marks.some((mark) => mark.from < span.to && mark.to > span.from) ? ' py-mark' : ''}`}>{source.slice(span.from, span.to)}</span>)}</>;
}

export function yamlNewlineEdit(text: string, start: number, end: number): TextEdit {
  const from = Math.min(start, end), to = Math.max(start, end);
  const line = text.slice(text.lastIndexOf('\n', from - 1) + 1, from);
  const indent = /^ */.exec(line)?.[0] ?? '';
  const next = /:\s*(?:#.*)?$/.test(line) ? `${indent}  ` : /^ *-\s+/.test(line) ? `${indent}- ` : indent;
  const insert = `\n${next}`;
  return { from, to, insert, selStart: from + insert.length, selEnd: from + insert.length };
}
