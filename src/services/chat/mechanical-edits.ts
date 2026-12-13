import { headingProtectedLines } from "../clipping/heading-structure";

export type HighlightAction = "strip" | "count";

const STRIP_HIGHLIGHT = /^(?:去掉|删除|清除|移除|去除)(?:文章(?:里|中)的?|全文|整篇)?(?:所有|全部)?(?:的)?高亮(?:信息|标记|内容)?$/;
const STRIP_REMAIN = /^还有高亮(?:需要|要)(?:去除|去掉|清除|删除)$/;
const COUNT_HIGHLIGHT = /^(?:还有|还剩|剩下)(?:多少|几个)?(?:处|个)?高亮$/;

/**
 * Recognize only the few unambiguous highlight instructions. Anything else — a question about
 * highlights, "删除高亮的段落", or a compound request like "去掉高亮并改短开头" — returns null and
 * falls through to the ordinary edit flow. No model call is used to classify this.
 */
export function detectHighlightRequest(question: string): HighlightAction | null {
  const text = question.trim().replace(/[。！!？?]+$/, "");
  if (STRIP_HIGHLIGHT.test(text) || STRIP_REMAIN.test(text)) return "strip";
  if (COUNT_HIGHLIGHT.test(text) || /^(?:还有|还有没有|有没有)高亮[吗么]?$/.test(text)) return "count";
  return null;
}

/**
 * Remove paired highlight markers (`==x==` and `<mark>x</mark>`) from the note. Obsidian renders
 * `==` across soft line breaks, so a paragraph is scanned as one block instead of one line at a
 * time. Frontmatter, code fences, math blocks, quotes, tables and unfenced code are left untouched;
 * inline code, links, inline math and HTML comments protect their markers too. Returns the new
 * content and the number of marker pairs actually removed.
 */
export function stripHighlights(content: string): { content: string; removed: number } {
  let current = content;
  let removed = 0;
  // Nested markers (`<mark>==x==</mark>`) need more than one pass to fully clear.
  for (let pass = 0; pass < 3; pass += 1) {
    const result = stripHighlightsPass(current);
    removed += result.removed;
    current = result.content;
    if (result.removed === 0) break;
  }
  return { content: current, removed };
}

function stripHighlightsPass(content: string): { content: string; removed: number } {
  const lines = content.split("\n");
  const protectedLines = headingProtectedLines(content);
  const frontmatterEnd = lines[0]?.trim() === "---"
    ? lines.findIndex((line, index) => index > 0 && line.trim() === "---")
    : -1;
  const out = lines.slice();
  let removed = 0;
  let start = 0;
  const flush = (from: number, to: number): void => {
    if (from >= to) return;
    const block = stripHighlightsInBlock(out.slice(from, to).join("\n"));
    if (!block.removed) return;
    const parts = block.text.split("\n");
    if (parts.length !== to - from) return;
    // Removing markers must not open a heading, fence, quote or list on any line of the block.
    for (let k = 0; k < parts.length; k += 1) {
      if (BLOCK_START.test(parts[k].trim()) && !BLOCK_START.test(lines[from + k].trim())) return;
    }
    removed += block.removed;
    for (let k = 0; k < parts.length; k += 1) out[from + k] = parts[k];
  };
  for (let index = 0; index < lines.length; index += 1) {
    if (protectedLines.has(index) || (frontmatterEnd >= 0 && index <= frontmatterEnd) || !lines[index].trim()) {
      flush(start, index);
      start = index + 1;
    }
  }
  flush(start, lines.length);
  return { content: out.join("\n"), removed };
}

function stripHighlightsInBlock(text: string): { text: string; removed: number } {
  const spans = inlineProtectedSpans(text);
  const isProtected = (index: number): boolean => spans.some((span) => index >= span.start && index < span.end);
  const drop = new Set<number>();
  let removed = 0;
  let index = 0;
  while (index < text.length) {
    if (isProtected(index)) {
      index += 1;
      continue;
    }
    if (text.startsWith("==", index)) {
      const close = findClose(text, index + 2, "==", isProtected);
      // `====` is a setext heading underline, not an empty highlight.
      if (close !== -1 && text.slice(index + 2, close).trim()) {
        drop.add(index);
        drop.add(index + 1);
        drop.add(close);
        drop.add(close + 1);
        removed += 1;
        index = close + 2;
        continue;
      }
    } else if (text.startsWith("<mark>", index)) {
      const close = text.indexOf("</mark>", index + 6);
      if (close !== -1 && !isProtected(close) && text.slice(index + 6, close).trim()) {
        for (let i = index; i < index + 6; i += 1) drop.add(i);
        for (let i = close; i < close + 7; i += 1) drop.add(i);
        removed += 1;
        index = close + 7;
        continue;
      }
    }
    index += 1;
  }
  if (!removed) return { text, removed: 0 };
  let out = "";
  for (let i = 0; i < text.length; i += 1) if (!drop.has(i)) out += text[i];
  return { text: out, removed };
}

function findClose(text: string, from: number, marker: string, isProtected: (index: number) => boolean): number {
  for (let i = from; i < text.length - 1; i += 1) {
    if (isProtected(i)) continue;
    if (text.startsWith(marker, i)) return i;
  }
  return -1;
}

/** Removing the markers must not turn the whole line into a heading, fence, quote, list or divider. */
const BLOCK_START = /^(?:#{1,6}\s|>{1,}|\||`{3,}|~{3,}|-{3,}|\*{3,}|=+$|[-+]\s+|\d+[.)]\s+)/;

interface Span {
  start: number;
  end: number;
}

/** Inline regions that must not have their markers removed: code, links, math and comments. */
function inlineProtectedSpans(text: string): Span[] {
  const spans: Span[] = [];
  let index = 0;
  while (index < text.length) {
    const ticks = /^`+/.exec(text.slice(index));
    if (ticks) {
      const run = ticks[0];
      const close = text.indexOf(run, index + run.length);
      if (close !== -1) {
        spans.push({ start: index, end: close + run.length });
        index = close + run.length;
        continue;
      }
    }
    if (text[index] === "$" && text[index + 1] !== "$") {
      const close = text.indexOf("$", index + 1);
      if (close !== -1) {
        spans.push({ start: index, end: close + 1 });
        index = close + 1;
        continue;
      }
    }
    if (text[index] === "!" && text[index + 1] === "[") {
      const end = linkEnd(text, index + 1);
      if (end !== -1) {
        spans.push({ start: index, end });
        index = end;
        continue;
      }
    }
    if (text[index] === "[") {
      if (text[index + 1] === "[") {
        const close = text.indexOf("]]", index + 2);
        if (close !== -1) {
          spans.push({ start: index, end: close + 2 });
          index = close + 2;
          continue;
        }
      } else {
        const end = linkEnd(text, index);
        if (end !== -1) {
          spans.push({ start: index, end });
          index = end;
          continue;
        }
      }
    }
    if (text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      if (close !== -1) {
        spans.push({ start: index, end: close + 3 });
        index = close + 3;
        continue;
      }
    }
    index += 1;
  }
  return spans;
}

function linkEnd(text: string, bracketIndex: number): number {
  const close = text.indexOf("]", bracketIndex + 1);
  if (close === -1) return -1;
  if (text[close + 1] === "(") {
    // A destination may contain balanced parentheses: `.../a(b)/c`.
    let depth = 1;
    for (let i = close + 2; i < text.length; i += 1) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
    }
    return close + 1;
  }
  return close + 1;
}
