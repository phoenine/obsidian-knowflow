import { inlineCodeClosingIndex, protectedLineIndices, protectedRanges } from "../clipping/protected-markdown";

/**
 * Verbatim-quote matching for evidence returned by the model.
 *
 * Only Markdown emphasis that wraps text is removed (`**x**`, `==x==`, `*x*`, `` `x` ``, `<u>x</u>`).
 * A marker must touch the text on both sides, so operators such as `count == limit`, `a * b` or `<=` keep
 * their meaning and cannot be dropped to make a quote match.
 */
export function sourceContainsQuote(content: string, quote: string): boolean {
  const normalizedQuote = normalizeQuote(quote);
  return isQuotable(normalizedQuote) && (content.includes(quote) || normalizeQuote(content).includes(normalizedQuote));
}

/** At least four characters, and not only punctuation or markup. */
function isQuotable(normalized: string): boolean {
  return normalized.replace(/\s/g, "").length >= 4 && /[\p{L}\p{N}]/u.test(normalized);
}

export function normalizeQuote(value: string, forNavigation = false): string {
  return unwrapQuoteLines(value.replace(/\r\n/g, "\n").split("\n"), forNavigation)
    .join("\n")
    .replace(/[ \t]*(?:\n[ \t]*)+/g, " ")
    .trim();
}

/** Returns the original line of each matching occurrence, preferring verbatim matches. */
export function findSourceQuoteLines(content: string, excerpt: string, firstLine = 0, endLine?: number): number[] {
  const quote = excerpt.replace(/\r\n/g, "\n").trim();
  const normalized = normalizeQuote(quote, true);
  if (!isQuotable(normalized)) return [];

  const lines = content.replace(/\r\n/g, "\n").split("\n").slice(firstLine, endLine);
  const exact = matchingQuoteLines(lines, quote, "\n");
  const matches = exact.length > 0 ? exact : matchingQuoteLines(unwrapQuoteLines(lines, true), normalized, " ");
  return matches.map((line) => line + firstLine);
}

function unwrapQuoteLines(lines: string[], forNavigation = false): string[] {
  const protectedLines = protectedLineIndices(protectedRanges(lines));
  return lines.map((line, index) => protectedLines.has(index) ? line : unwrapInlineMarkup(line, forNavigation));
}

function matchingQuoteLines(lines: string[], quote: string, separator: "\n" | " "): number[] {
  const parts: string[] = [];
  const starts: Array<{ offset: number; line: number }> = [];
  let offset = 0;
  for (const [line, value] of lines.entries()) {
    const part = separator === " " ? value.trim() : value;
    if (separator === " " && !part) continue;
    starts.push({ offset, line });
    parts.push(part);
    offset += part.length + separator.length;
  }

  const text = parts.join(separator);
  const matches: number[] = [];
  let index = 0;
  for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1)) {
    while (index + 1 < starts.length && starts[index + 1].offset <= start) index += 1;
    matches.push(starts[index].line);
  }
  return matches;
}

function unwrapInlineMarkup(line: string, forNavigation: boolean): string {
  const runs = /`+/g;
  let result = "";
  let last = 0;
  for (let run = runs.exec(line); run; run = runs.exec(line)) {
    if (line[run.index - 1] === "\\") continue;
    const closing = inlineCodeClosingIndex(line, run.index, run[0]);
    if (closing < 0) continue;
    result += unwrapProseMarkup(line.slice(last, run.index), forNavigation) + line.slice(runs.lastIndex, closing);
    last = runs.lastIndex = closing + run[0].length;
  }
  return result + unwrapProseMarkup(line.slice(last), forNavigation);
}

function unwrapProseMarkup(text: string, forNavigation: boolean): string {
  const unwrapped = text.replace(/<u>(.+?)<\/u>/gi, "$1")
    .replace(/(^|[^\p{L}\p{N}\\*~=])(\*\*|==|~~|\*)(?=\S)(.*?\S)\2(?=$|[^\p{L}\p{N}*~=])/gu, "$1$3");
  // In Chinese prose, inline emphasis (bold, highlight, strikethrough, italic) can touch adjacent Han characters without spaces.
  if (!forNavigation) return unwrapped;
  return unwrapped
    .replace(/(^|\p{Script=Han}|[^\p{L}\p{N}\\*])\*\*(?=\S)([^*]*?\S)\*\*(?=$|\p{Script=Han}|[^\p{L}\p{N}*])/gu, "$1$2")
    .replace(/(^|\p{Script=Han}|[^\p{L}\p{N}\\=])==(?=\S)([^=]*?\S)==(?=$|\p{Script=Han}|[^\p{L}\p{N}=])/gu, "$1$2")
    .replace(/(^|\p{Script=Han}|[^\p{L}\p{N}\\~])~~(?=\S)([^~]*?\S)~~(?=$|\p{Script=Han}|[^\p{L}\p{N}~])/gu, "$1$2")
    .replace(/(^|\p{Script=Han}|[^\p{L}\p{N}\\*])\*(?=\S)([^*]*?\S)\*(?=$|\p{Script=Han}|[^\p{L}\p{N}*])/gu, "$1$2");
}
