/** AST adapter for the pure local-SPAN plan shared with NetScope. */
import type { ConfigAst } from '../../contracts/config.js';
import { configTextLinesOf } from '../../cli/config-text.js';
import { readSpanLines, spanPlan, type SpanSession, type SpanPlan } from '../../core/span.js';
export * from '../../core/span.js';

export function readSpanSessions(config: ConfigAst): SpanSession[] {
  return readSpanLines(configTextLinesOf(config.root));
}

export function readSpanPlan(config: ConfigAst): SpanPlan {
  return spanPlan(readSpanSessions(config));
}
