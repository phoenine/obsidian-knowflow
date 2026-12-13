import { protectedLineIndices, protectedRanges } from "./protected-markdown";
import { stripHeadingNumberPrefix, unfencedCodeRanges } from "./formatting-candidates";

export type HeadingEditType = "format" | "level" | "demote";

export interface HeadingInput {
  mode: "full" | "compressed";
  text: string;
  tokens: number;
  /** What the model saw for every line it may edit, keyed by zero-based line index. */
  shown: Map<number, ShownLine>;
}

interface ShownLine {
  text: string;
  truncated: boolean;
}

export interface HeadingEditResult {
  content: string;
  applied: number;
  rejected: number;
}

interface PlannedEdit {
  index: number;
  next: string;
  direct: boolean;
}

export const HEADING_FULL_BUDGET = 16000;
export const HEADING_COMPRESSED_BUDGET = 32000;
const COMPRESSED_LINE_LIMIT = 80;
const COMPRESSED_PREFIX = 60;
const ATX = /^( {0,3})(#{1,6})(?:[ \t]+|$)(.*)$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const EDIT_TYPES = new Set<HeadingEditType>(["format", "level", "demote"]);

/** Rough token count used only for the input budget: one per CJK character, about 3.5 characters otherwise. */
export function estimateTokens(text: string): number {
  const cjk = text.match(/[\u3000-\u9fff\uff00-\uffef]/g)?.length ?? 0;
  return Math.ceil(cjk + (text.length - cjk) / 3.5);
}

export function buildHeadingInput(content: string, protectedKinds = headingProtectedLines(content)): HeadingInput | { skipped: string } {
  const lines = content.split("\n");
  const full = renderInput(lines, protectedKinds, false);
  const fullTokens = estimateTokens(full.text);
  if (fullTokens <= HEADING_FULL_BUDGET) return { mode: "full", text: full.text, tokens: fullTokens, shown: full.shown };
  const compressed = renderInput(lines, protectedKinds, true);
  const compressedTokens = estimateTokens(compressed.text);
  if (compressedTokens <= HEADING_COMPRESSED_BUDGET) {
    return { mode: "compressed", text: compressed.text, tokens: compressedTokens, shown: compressed.shown };
  }
  return { skipped: "正文过长" };
}

export function readHeadingEdits(payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { edits?: unknown }).edits)) {
    throw new Error("标题结构缺少 edits 数组。");
  }
  return (payload as { edits: unknown[] }).edits;
}

/**
 * The model decides which lines are headings and at what level. The program only checks that every edit
 * points at the line the model saw, that nothing but heading markers changed, and that no new downward
 * level skip appears. The written text always comes from the source line, never from the model.
 */
export function applyHeadingEdits(content: string, input: Pick<HeadingInput, "shown">, edits: unknown[]): HeadingEditResult {
  if (!edits.length) return { content, applied: 0, rejected: 0 };
  const lines = content.split("\n");
  const locate = headingLocator(lines, input.shown);
  const suggestions = new Map<number, Map<string, PlannedEdit>>();
  let duplicates = 0;
  for (const raw of edits) {
    const edit = planEdit(lines, locate, raw);
    if (!edit || comparable(edit.next) !== comparable(lines[edit.index])) continue;
    const choices = suggestions.get(edit.index) ?? new Map<string, PlannedEdit>();
    const prior = choices.get(edit.next);
    if (prior) duplicates += 1;
    if (!prior || edit.direct) choices.set(edit.next, edit);
    suggestions.set(edit.index, choices);
  }
  // Prefer a verified line number over a relocated echo. Never break ties by response order.
  const byLine = new Map<number, PlannedEdit>();
  for (const [index, choices] of suggestions) {
    const all = [...choices.values()];
    const direct = all.filter((edit) => edit.direct);
    const best = direct.length ? direct : all;
    if (best.length === 1) byLine.set(index, best[0]);
  }
  const applied = applyCompatibleEdits(lines, input.shown, byLine);
  return { content: lines.join("\n"), applied, rejected: edits.length - duplicates - applied };
}

/** Numbering is the user's choice: strip only when the setting is explicitly on. */
export function shouldStripHeadingNumbers(setting: boolean | undefined): boolean {
  return setting === true;
}

/** Remove the number before each heading. Only used when the user turned the setting on. */
export function stripHeadingNumbers(content: string, protectedLines = headingProtectedLines(content)): string {
  const lines = content.split("\n");
  return lines.map((line, index) => {
    if (protectedLines.has(index)) return line;
    const match = ATX.exec(line);
    if (!match) return line;
    const text = match[3].trim();
    const title = stripHeadingNumberPrefix(text);
    return title && title !== text ? `${match[1]}${match[2]} ${title}` : line;
  }).join("\n");
}

/** Lines the heading step must neither show in full nor edit, with a short label for the placeholder. */
export function headingProtectedLines(content: string): Map<number, string> {
  const lines = content.split("\n");
  const kinds = new Map<number, string>();
  const ranges = protectedRanges(lines);
  for (const { start, end, marker } of ranges) {
    const kind = marker === "$$" ? "公式" : marker === "%%" ? "批注" : "代码";
    for (let index = start; index <= end; index += 1) kinds.set(index, kind);
  }
  let inComment = false;
  for (const [index, line] of lines.entries()) {
    if (kinds.has(index)) continue;
    const trimmed = line.trim();
    if (inComment || trimmed.startsWith("<!--")) {
      kinds.set(index, "注释");
      inComment = !trimmed.slice(inComment ? 0 : 4).includes("-->");
    } else if (trimmed.startsWith(">")) kinds.set(index, "引用");
    else if (trimmed.startsWith("%%") && trimmed.endsWith("%%")) kinds.set(index, "批注");
    else if (trimmed && /^(?: {4}|\t)/.test(line)) kinds.set(index, "缩进内容");
  }
  // GFM tables may omit the outer pipes; the delimiter row under the header is what makes them tables.
  for (const [index, line] of lines.entries()) {
    const header = lines[index - 1];
    if (!header?.includes("|") || !line.includes("|") || !TABLE_DELIMITER.test(line)) continue;
    if (kinds.has(index) || kinds.has(index - 1) || ATX.test(header) || LIST_ITEM.test(header)) continue;
    kinds.set(index - 1, "表格");
    kinds.set(index, "表格");
    for (let row = index + 1; row < lines.length; row += 1) {
      const body = lines[row];
      if (!body.trim() || kinds.has(row) || ATX.test(body) || LIST_ITEM.test(body)) break;
      kinds.set(row, "表格");
    }
  }
  for (const [index, line] of lines.entries()) {
    if (line.trimStart().startsWith("|") && !kinds.has(index)) kinds.set(index, "表格");
  }
  // Unfenced code is fenced only after this step. A `# comment` inside it already reads as a heading,
  // so the suspected range and any heading line glued to it stay out of reach.
  for (let { start, end } of unfencedCodeRanges(lines, protectedLineIndices(ranges))) {
    while (start > 0 && !kinds.has(start - 1) && ATX.test(lines[start - 1])) start -= 1;
    while (end + 1 < lines.length && !kinds.has(end + 1) && ATX.test(lines[end + 1])) end += 1;
    for (let index = start; index <= end; index += 1) if (!kinds.has(index)) kinds.set(index, "疑似代码");
  }
  return kinds;
}

function renderInput(lines: string[], kinds: Map<number, string>, compress: boolean): { text: string; shown: Map<number, ShownLine> } {
  const output: string[] = [];
  const shown = new Map<number, ShownLine>();
  for (let index = 0; index < lines.length; index += 1) {
    const kind = kinds.get(index);
    if (kind) {
      let end = index;
      while (end + 1 < lines.length && kinds.get(end + 1) === kind) end += 1;
      output.push(`${end > index ? `${index + 1}-${end + 1}` : index + 1}|[${kind}]`);
      index = end;
      continue;
    }
    const line = lines[index];
    if (!line.trim()) continue;
    const truncated = compress && line.length > COMPRESSED_LINE_LIMIT && !ATX.test(line);
    const text = truncated ? line.slice(0, COMPRESSED_PREFIX) : line;
    shown.set(index, { text, truncated });
    output.push(`${index + 1}|${truncated ? compressedLabel(text, line.length) : text}`);
  }
  return { text: output.join("\n"), shown };
}

function compressedLabel(prefix: string, length: number): string {
  return `${prefix}…（共 ${length} 字）`;
}

function planEdit(lines: string[], locate: (index: number, echo: string) => number | undefined, raw: unknown): PlannedEdit | null {
  if (!raw || typeof raw !== "object") return null;
  const edit = raw as Record<string, unknown>;
  if (!EDIT_TYPES.has(edit.type as HeadingEditType) || typeof edit.line !== "number" || !Number.isInteger(edit.line)) return null;
  if (typeof edit.text !== "string") return null;
  const index = locate(edit.line - 1, edit.text);
  if (index === undefined) return null;
  const direct = index === edit.line - 1;

  const current = lines[index];
  const heading = ATX.exec(current);
  const level = typeof edit.level === "number" && Number.isInteger(edit.level) && edit.level >= 2 && edit.level <= 4 ? edit.level : 0;
  if (edit.type === "format") {
    if (heading || !level || /^\s*(?:[-*+]\s|!\[|\[\[|<|---+\s*$)/.test(current)) return null;
    if (LIST_ITEM.test(current) && !isStandaloneNumberedLine(lines, index)) return null;
    const text = unbold(current.trim());
    return text ? { index, direct, next: `${"#".repeat(level)} ${text}` } : null;
  }
  if (!heading) return null;
  const text = heading[3].trim();
  if (edit.type === "level") {
    if (!level || level === heading[2].length || !text) return null;
    return { index, direct, next: `${heading[1]}${"#".repeat(level)} ${text}` };
  }
  return text ? { index, direct, next: text } : null;
}

/**
 * `1. 引言` between paragraphs is a lost section heading, even when its first paragraph follows
 * on the next line. Indentation, a sibling list item, or indented text directly under the line
 * still mark a real list item and must stay in the list.
 */
function isStandaloneNumberedLine(lines: string[], index: number): boolean {
  if (/^\s/.test(lines[index])) return false;
  const neighbour = (step: -1 | 1): string | undefined => {
    for (let other = index + step; other >= 0 && other < lines.length; other += step) {
      if (lines[other].trim()) return lines[other];
    }
    return undefined;
  };
  const next = neighbour(1);
  if (next !== undefined && (/^\s/.test(next) || LIST_ITEM.test(next))) return false;
  const previous = neighbour(-1);
  return !(previous !== undefined && LIST_ITEM.test(previous));
}

/** Match at the given line first. Only relocate when the editable source is unique. */
function headingLocator(lines: string[], shown: Map<number, ShownLine>) {
  const numbered = new Map<string, number | null>();
  const titles = new Map<string, number | null>();
  const record = (map: Map<string, number | null>, key: string, index: number) => {
    if (key) map.set(key, map.has(key) && map.get(key) !== index ? null : index);
  };
  const variants = (index: number, seen: ShownLine) => seen.truncated
    ? [lines[index], seen.text, compressedLabel(seen.text, lines[index].length)]
    : [lines[index]];
  for (const [index, seen] of shown) {
    for (const text of variants(index, seen)) {
      const key = comparable(text);
      const title = titleKey(text);
      if (key !== title) record(numbered, key, index);
      record(titles, title, index);
    }
  }
  return (index: number, echo: string): number | undefined => {
    const key = comparable(echo);
    if (!key) return undefined;
    const title = titleKey(echo);
    const seen = shown.get(index);
    if (seen && variants(index, seen).some((text) => comparable(text) === key || (key === title && titleKey(text) === key))) {
      return index;
    }
    // Never discard an explicit number to force a match with a different section.
    if (key !== title) return numbered.get(key) ?? undefined;
    return titles.get(title) ?? undefined;
  };
}

function titleKey(text: string): string {
  return unbold(stripHeadingNumberPrefix(headingText(text))).replace(/\s+/g, "");
}

function comparable(text: string): string {
  return headingText(text).replace(/\s+/g, "");
}

function headingText(text: string): string {
  return unbold(text.trim().replace(/^#{1,6}(?:[ \t]+|$)/, "").trim());
}

function unbold(text: string): string {
  return text.replace(/^\*\*([^*](?:.*[^*])?)\*\*$/, "$1").trim();
}

interface HeadingPlan {
  count: number;
  last?: { edit: PlannedEdit; previous: HeadingPlan };
}

/** Keep the most edits without adding a level skip. Only the last heading level matters
 * for the next decision, so we need at most six alternatives even for a long article. */
function applyCompatibleEdits(lines: string[], shown: Map<number, ShownLine>, edits: Map<number, PlannedEdit>): number {
  const levelOf = (line: string) => ATX.exec(line)?.[2].length ?? 0;
  let originalLevel = 1;
  let plans = new Map<number, HeadingPlan>([[1, { count: 0 }]]);
  for (const [index, line] of lines.entries()) {
    if (!shown.has(index)) continue;
    const level = levelOf(line);
    const edit = edits.get(index);
    if (!level && !edit) continue;
    const allowedDepth = Math.max(1, level - originalLevel);
    if (level) originalLevel = level;
    const next = new Map<number, HeadingPlan>();
    for (const [previous, plan] of plans) {
      const consider = (target: number, change?: PlannedEdit) => {
        if (target > previous + allowedDepth) return;
        const end = target || previous;
        const count = plan.count + (change ? 1 : 0);
        if ((next.get(end)?.count ?? -1) >= count) return;
        next.set(end, change ? { count, last: { edit: change, previous: plan } } : plan);
      };
      consider(level);
      if (edit) consider(levelOf(edit.next), edit);
    }
    plans = next;
  }
  const best = [...plans.values()].reduce((a, b) => a.count >= b.count ? a : b);
  for (let step = best.last; step; step = step.previous.last) {
    lines[step.edit.index] = step.edit.next;
  }
  return best.count;
}
