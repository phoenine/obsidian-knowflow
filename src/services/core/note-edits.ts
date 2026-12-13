import { protectedLineIndices, protectedRanges } from "../clipping/protected-markdown";

/**
 * One confirmed change against the original Markdown.
 * `paragraph` is the preview-time paragraph. Inserts always carry it.
 * Freshness suggestions carry it on every op so a changed paragraph drops the whole suggestion.
 * Callout inserts set `stack` so several notes can share one paragraph boundary.
 * Heading numbers are left untouched; Obsidian's own numbering plugin owns those.
 */
export interface NoteEdit {
  op: "insert" | "replace" | "delete";
  anchor: string;
  at?: "before" | "after";
  text?: string;
  paragraph?: string;
  stack?: boolean;
  scope?: NoteEditTarget & { snapshot: string };
  /** A highlight label for an otherwise unlabelled whole code block. */
  language?: string;
}

export interface NoteEditTarget {
  start: number;
  text: string;
  codeBlock?: boolean;
  /** Set for whole blocks in an article, absent for a selection or an explicit code request. */
  kind?: "heading" | "paragraph" | "list" | "code";
}
export interface TargetChange {
  op?: NoteEdit["op"];
  at?: NoteEdit["at"];
  content: string;
  language?: string;
}

export interface EditItem {
  edits: NoteEdit[];
  /** Set when the item cannot be located even against the preview text. */
  skip?: EditSkipReason;
}

export type EditSkipReason = "missing" | "ambiguous" | "paragraph" | "conflict" | "span" | "protected";

export interface EditCommit {
  content: string;
  written: number[];
  skipped: Array<{ index: number; reason: EditSkipReason }>;
}

const FRONTMATTER = /^(?:\uFEFF)?---[ \t]*\n(?:[^\n]*\n)*?---[ \t]*(?:\n|$)/;
const MANAGED_CALLOUT = /^> \[!(?:summary|question)\][+-]?\s+(?:AI 摘要|Quiz)\s*$/;
const LEGACY_RELATED = "> [!info]- KnowFlow 相关文章";
const KNOWLEDGE_NOTE = /^> \[!note\]-?\s*KnowFlow (?:时效更新|知识更新) · \d{4}-\d{2}-\d{2}$/;
const KNOWLEDGE_START = "<!-- knowflow:knowledge-points:start -->";
const KNOWLEDGE_END = "<!-- knowflow:knowledge-points:end -->";
const HEADING = /^ {0,3}#{1,6}[ \t]+\S/;
const WORD = /[A-Za-z0-9]/;

interface NoteView {
  normalized: string;
  /** normalized index → original index. The last entry is original.length. */
  map: number[];
  newline: "\n" | "\r\n";
}

interface Paragraph {
  start: number;
  end: number;
  text: string;
  unclosedFrom: number | undefined;
}

interface Located {
  item: number;
  start: number;
  end: number;
  text: string;
  /** Freshness callouts may share a boundary. Chat inserts may not. */
  stack: boolean;
}

interface FoundAnchor {
  start: number;
  end: number;
  originalStart: number;
  originalEnd: number;
  scope?: { start: number; end: number };
}

/** Turn model output into items. Invalid anchors are returned separately and are not confirmable. */
export function prepareChatEdits(
  original: string,
  edits: NoteEdit[],
  targets: readonly NoteEditTarget[] = []
): { items: EditItem[]; rejected: Array<{ index: number; reason: EditSkipReason }> } {
  const view = openNote(original);
  const scopes = targets.map((target) => ({ ...target, snapshot: view.normalized }));
  const items: EditItem[] = [];
  const rejected: Array<{ index: number; reason: EditSkipReason }> = [];
  edits.slice(0, 8).forEach((edit, index) => {
    const prepared = previewEdit(view, edit, scopes);
    if ("reason" in prepared) rejected.push({ index, reason: prepared.reason });
    else items.push({ edits: [prepared] });
  });
  return { items, rejected };
}

function openingLine(markdown: string, bodyStart: number): string {
  return markdown.slice(markdown.lastIndexOf("\n", bodyStart - 2) + 1, bodyStart - 1);
}

export function codeBlockLanguage(markdown: string, bodyStart: number): string {
  return openingLine(markdown, bodyStart).replace(/^ {0,3}(?:\x60{3,}|~{3,})/, "").trim();
}

// Only add syntax highlighting. Arbitrary fence labels can invoke Obsidian plugins.
const HIGHLIGHT_LANGUAGE = /^(?:c|cpp|csharp|cs|java|kotlin|scala|go|rust|swift|dart|python|py|ruby|php|javascript|js|typescript|ts|jsx|tsx|html|css|scss|xml|sql|bash|sh|shell|powershell|lua|r|json|yaml|toml|ini|diff|dockerfile|makefile)$/;

/** Changes have already been sorted by request ID. Never search other blocks for the same body. */
export function prepareTargetEdits(
  original: string, targets: readonly NoteEditTarget[], changes: readonly (TargetChange | null)[]
): ReturnType<typeof prepareChatEdits> {
  const view = openNote(original);
  const result: ReturnType<typeof prepareChatEdits> = { items: [], rejected: [] };
  targets.forEach((target, index) => {
    const change = changes[index];
    if (!change || (!target.codeBlock && !target.kind)) return;
    const op = change.op ?? "replace";
    let text = change.content.replace(/\r\n/g, "\n");
    let language: string | undefined;
    if (target.codeBlock) {
      if (op !== "replace") return;
      const current = codeBlockLanguage(view.normalized, target.start);
      const proposed = change.language?.trim().toLowerCase().replace(/^c\+\+$/, "cpp");
      if (/^(?:text|plain|plaintext)?$/i.test(current) && proposed && HIGHLIGHT_LANGUAGE.test(proposed)) language = proposed;
    }
    if (target.kind === "heading" && op === "replace") {
      const prefix = /^ {0,3}#{1,6}[ \t]+/;
      text = (prefix.exec(target.text)?.[0] ?? "") + text.replace(prefix, "");
    }
    if (op === "replace" && !language && text === target.text) return;
    const scope = { ...target, snapshot: view.normalized };
    const edit = previewEdit(view, { op, at: change.at, anchor: target.text, text, language }, [scope]);
    if ("reason" in edit) result.rejected.push({ index: result.items.length + result.rejected.length, reason: edit.reason });
    else result.items.push({ edits: [edit] });
  });
  return result;
}

/** Locate every selected item against one copy of the note, then write the ones that still fit. */
export function commitNoteEdits(original: string, items: EditItem[], selected: ReadonlySet<number>): EditCommit {
  const view = openNote(original);
  const skipped: Array<{ index: number; reason: EditSkipReason }> = [];
  const located = new Map<number, Located[]>();
  for (const index of [...selected].sort((a, b) => a - b)) {
    const item = items[index];
    if (!item) continue;
    if (item.skip) {
      skipped.push({ index, reason: item.skip });
      continue;
    }
    const ops: Located[] = [];
    let failed: EditSkipReason | null = null;
    for (const edit of item.edits) {
      const place = placeEdit(view, edit);
      if ("reason" in place) {
        failed = place.reason;
        break;
      }
      ops.push({ item: index, stack: Boolean(edit.stack), ...place });
    }
    if (failed) skipped.push({ index, reason: failed });
    else located.set(index, ops);
  }

  const conflicted = conflictingItems([...located.values()].flat());
  for (const index of conflicted) {
    located.delete(index);
    skipped.push({ index, reason: "conflict" });
  }

  const fences = closedCodeFences(original);
  let content = original;
  while (located.size) {
    const writes = [...located.values()].flat().sort(compareWrites);
    content = original;
    for (const write of writes) content = content.slice(0, write.start) + write.text + content.slice(write.end);
    const broken = findBrokenFences(fences, content, writes);
    if (!broken.length) break;
    const affected = new Set(writes.filter((write) => broken.some((fence) =>
      write.start < fence.after && write.end >= fence.opening
    )).map(({ item }) => item));
    const invalid = affected.size ? affected : [...located.keys()];
    for (const index of invalid) {
      located.delete(index);
      skipped.push({ index, reason: "protected" });
    }
    content = original;
  }
  skipped.sort((a, b) => a.index - b.index);
  return { content, written: [...located.keys()].sort((a, b) => a - b), skipped };
}

export function paragraphOf(original: string, anchor: string): string | null {
  const context = anchorContext(original, anchor);
  return typeof context === "string" ? null : context.paragraph;
}

/** The preview paragraph and the character immediately after a unique anchor. */
export function anchorContext(original: string, anchor: string): { paragraph: string; next: string } | EditSkipReason {
  const view = openNote(original);
  const found = findAnchor(view, anchor);
  if (!found) return "missing";
  if (Array.isArray(found)) return "ambiguous";
  return { paragraph: paragraphAt(view, found.start, found.end).text, next: view.normalized[found.end] ?? "" };
}

// An indexed block can end directly before a list or fence without a blank line.
function editParagraph(view: NoteView, edit: NoteEdit, found: FoundAnchor) {
  if (edit.scope?.kind && edit.anchor === edit.scope.text) {
    return { ...found, text: edit.anchor, unclosedFrom: undefined };
  }
  return paragraphAt(view, found.start, found.end);
}

function previewEdit(view: NoteView, edit: NoteEdit, scopes: NonNullable<NoteEdit["scope"]>[]): NoteEdit | { reason: EditSkipReason } {
  const matches = scopes.map((scope) => ({ scope, found: findAnchor(view, edit.anchor, scope) })).filter(({ found }) => found !== null);
  if (matches.length > 1) return { reason: "ambiguous" };
  const scoped = matches[0];
  const found = scopes.length ? scoped?.found : findAnchor(view, edit.anchor);
  if (!found) return { reason: "missing" };
  if (Array.isArray(found)) return { reason: "ambiguous" };
  if (scoped) edit = { ...edit, scope: scoped.scope };
  if (edit.op === "insert") {
    const paragraph = editParagraph(view, edit, found);
    const reason = checkInsert(view, paragraph, found, edit.at);
    return reason ? { reason } : { ...edit, paragraph: paragraph.text };
  }
  if (edit.paragraph !== undefined && edit.paragraph !== editParagraph(view, edit, found).text) return { reason: "paragraph" };
  if (!preservesFences(view, found, edit.text ?? "")) return { reason: "protected" };
  return edit;
}

function placeEdit(view: NoteView, edit: NoteEdit): { start: number; end: number; text: string } | { reason: EditSkipReason } {
  const found = findAnchor(view, edit.anchor, edit.scope);
  if (!found) return { reason: "missing" };
  if (Array.isArray(found)) return { reason: "ambiguous" };
  const paragraph = editParagraph(view, edit, found);
  if (edit.op === "insert") {
    const reason = checkInsert(view, paragraph, found, edit.at);
    if (reason) return { reason };
  }
  if (edit.paragraph !== undefined && edit.paragraph !== paragraph.text) return { reason: "paragraph" };
  const text = withNewline(edit.text ?? "", view.newline);
  if (edit.op !== "insert" && !preservesFences(view, found, edit.text ?? "")) return { reason: "protected" };
  if (edit.op === "replace" && edit.scope?.codeBlock && edit.anchor === edit.scope.text) {
    const opening = openingLine(view.normalized, found.start);
    if (opening !== openingLine(edit.scope.snapshot, edit.scope.start)) return { reason: "paragraph" };
    if (edit.language) {
      const marker = /^ {0,3}(?:\x60{3,}|~{3,})/.exec(opening)?.[0];
      if (!marker) return { reason: "protected" };
      const start = view.map[found.start - 1 - opening.length + marker.length];
      return { start, end: found.originalEnd, text: edit.language + view.newline + text };
    }
  }
  if (edit.op === "delete") {
    const gap = edit.scope?.kind && edit.anchor === edit.scope.text
      ? /^\n(?:[ \t]*\n)?/.exec(view.normalized.slice(found.end))?.[0] : undefined;
    return { start: found.originalStart, end: view.map[found.end + (gap?.length ?? 0)], text: "" };
  }
  if (edit.op === "replace") return { start: found.originalStart, end: found.originalEnd, text };
  const gap = view.newline + view.newline;
  if (edit.at === "before") {
    const start = paragraph.originalStart;
    return { start, end: start, text: `${text}${gap}` };
  }
  const suffix = view.normalized.slice(paragraph.end);
  const separator = suffix.trim() && !/^\n[ \t]*\n/.test(suffix) ? view.newline : "";
  return { start: paragraph.originalEnd, end: paragraph.originalEnd, text: `${gap}${text}${separator}` };
}

function conflictingItems(ops: Located[]): Set<number> {
  const conflicted = new Set<number>();
  for (let left = 0; left < ops.length; left += 1) {
    for (let right = left + 1; right < ops.length; right += 1) {
      const a = ops[left];
      const b = ops[right];
      if (!overlaps(a, b)) continue;
      conflicted.add(a.item);
      conflicted.add(b.item);
    }
  }
  return conflicted;
}

interface CodeFenceOffsets {
  marker: string;
  opening: number;
  closing: number;
  after: number;
}

function closedCodeFences(markdown: string): CodeFenceOffsets[] {
  const lines = lineTable(markdown);
  return protectedRanges(lines.map(({ text }) => text)).flatMap(({ marker, start, end, closed }) =>
    closed && /^[`~]/.test(marker) ? [{ marker, opening: lines[start].start, closing: lines[end].start, after: lines[end].end }] : []
  );
}

function findBrokenFences(fences: readonly CodeFenceOffsets[], content: string, writes: readonly Located[]): CodeFenceOffsets[] {
  if (!fences.length) return [];
  const updated = new Map(closedCodeFences(content).map((fence) => [fence.opening, fence]));
  const mapped = (offset: number): number => writes.reduce((position, write) =>
    write.end <= offset ? position + write.text.length - (write.end - write.start) : position, offset);
  return fences.filter((fence) => {
    const current = updated.get(mapped(fence.opening));
    return current?.marker !== fence.marker || current.closing !== mapped(fence.closing);
  });
}

/** Higher offsets first. A range that shares its start with an insert must run first, or the insert shifts the range onto the new text. */
function compareWrites(a: Located, b: Located): number {
  if (a.start !== b.start) return b.start - a.start;
  const aInsert = a.start === a.end;
  const bInsert = b.start === b.end;
  if (aInsert !== bInsert) return aInsert ? 1 : -1;
  return b.item - a.item;
}

function overlaps(a: Located, b: Located): boolean {
  const aInsert = a.start === a.end;
  const bInsert = b.start === b.end;
  if (aInsert && bInsert) return a.start === b.start && !(a.stack && b.stack);
  if (aInsert) return b.start < a.start && a.start < b.end;
  if (bInsert) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

function findAnchor(view: NoteView, anchor: string, scope?: NoteEdit["scope"]): FoundAnchor | Array<unknown> | null {
  const needle = anchor.replace(/\r\n/g, "\n");
  if (!needle.trim()) return null;
  const excluded = exclusionRanges(view.normalized);
  const hits: Array<{ start: number; end: number }> = [];
  let from = scope?.start ?? 0;
  if (scope && scope.snapshot !== view.normalized) {
    const hits = scopePositions(view.normalized, scope);
    if (hits.length === 0) return null;
    if (hits.length > 1 || scopePositions(scope.snapshot, scope).length > 1) return [];
    [from] = hits;
  }
  if (scope && !view.normalized.startsWith(scope.text, from)) return null;
  const scopeStart = from;
  const limit = scope ? from + scope.text.length : view.normalized.length;
  while (from < limit) {
    const start = view.normalized.indexOf(needle, from);
    if (start < 0 || start + needle.length > limit) break;
    const end = start + needle.length;
    from = start + 1;
    if (excluded.some((range) => start < range.end && end > range.start)) continue;
    if (!wordBounded(view.normalized, start, end)) continue;
    hits.push({ start, end });
    if (hits.length > 1) return hits;
  }
  const hit = hits[0];
  if (!hit) return null;
  return {
    ...hit,
    originalStart: view.map[hit.start],
    originalEnd: view.map[hit.end],
    scope: scope ? { start: scopeStart, end: limit } : undefined
  };
}

function scopePositions(markdown: string, scope: NoteEditTarget): number[] {
  if (scope.kind) {
    return articleBlocks(markdown).filter((target) => target.kind === scope.kind && target.text === scope.text)
      .map(({ start }) => start);
  }
  if (scope.codeBlock) {
    const lines = lineTable(markdown);
    return protectedRanges(lines.map(({ text }) => text)).flatMap(({ start, end, closed, marker }) => {
      if (!closed || !/^[`~]/.test(marker)) return [];
      const offset = lines[start + 1].start;
      return markdown.slice(offset, lines[end].start - 1) === scope.text ? [offset] : [];
    });
  }
  const first = markdown.indexOf(scope.text);
  if (first < 0) return [];
  const second = markdown.indexOf(scope.text, first + 1);
  return second < 0 ? [first] : [first, second];
}

function checkInsert(view: NoteView, paragraph: Paragraph, anchor: FoundAnchor, at: NoteEdit["at"]): EditSkipReason | undefined {
  const before = view.normalized.slice(Math.min(anchor.start, paragraph.start), paragraph.start);
  const after = view.normalized.slice(paragraph.end, Math.max(anchor.end, paragraph.end));
  if (before.trim() || after.trim()) return "span";
  const offset = at === "before" ? paragraph.start : paragraph.end;
  if (anchor.scope && (offset < anchor.scope.start || offset > anchor.scope.end)) return "span";
  return paragraph.unclosedFrom !== undefined && offset > paragraph.unclosedFrom ? "protected" : undefined;
}

function preservesFences(view: NoteView, found: { start: number; end: number }, replacement: string): boolean {
  const lines = lineTable(view.normalized);
  const fences = protectedRanges(lines.map(({ text }) => text)).filter(({ marker }) => marker[0] === "`" || marker[0] === "~");
  for (const fence of fences) {
    const opener = lines[fence.start];
    const closer = lines[fence.end];
    if (found.end <= opener.start || found.start >= closer.end) continue;
    if (!fence.closed || found.start < opener.end || found.end >= closer.start) return false;
    const text = replacement.replace(/\r\n/g, "\n");
    const updated = view.normalized.slice(0, found.start) + text + view.normalized.slice(found.end);
    const extraLines = text.split("\n").length - view.normalized.slice(found.start, found.end).split("\n").length;
    if (!protectedRanges(updated.split("\n")).some((range) =>
      range.closed && range.start === fence.start && range.end === fence.end + extraLines && range.marker === fence.marker
    )) return false;
  }
  return true;
}

function paragraphAt(view: NoteView, start: number, end: number): Paragraph & { originalStart: number; originalEnd: number } {
  const lines = lineTable(view.normalized);
  const ranges = protectedRanges(lines.map((line) => line.text));
  const protectedLines = protectedLineIndices(ranges);
  const unclosed = ranges.find((range) => !range.closed);
  const excluded = exclusionRanges(view.normalized);
  const excludedLine = (line: number): boolean => {
    const entry = lines[line];
    return Boolean(entry && excluded.some((range) => entry.start < range.end && entry.end > range.start));
  };
  const inside = lines.findIndex((line) => start < line.end && end > line.start);
  const index = inside < 0 ? lines.length - 1 : inside;
  const boundary = (line: number): boolean => {
    const entry = lines[line];
    if (!entry) return false;
    if (excludedLine(line)) return true;
    if (protectedLines.has(line)) return false;
    return !entry.text.trim() || HEADING.test(entry.text);
  };
  let first = index;
  let last = index;
  if (!(lines[index] && HEADING.test(lines[index].text) && !protectedLines.has(index))) {
    while (first > 0 && !boundary(first - 1)) first -= 1;
    while (last + 1 < lines.length && !boundary(last + 1)) last += 1;
  }
  const textStart = lines[first]?.start ?? 0;
  const textEnd = lines[last] ? lines[last].start + lines[last].text.length : view.normalized.length;
  return {
    start: textStart,
    end: textEnd,
    text: view.normalized.slice(textStart, textEnd),
    unclosedFrom: unclosed && lines[unclosed.start].start,
    originalStart: view.map[textStart] ?? 0,
    originalEnd: view.map[textEnd] ?? view.map[view.map.length - 1]
  };
}

function lineTable(normalized: string): Array<{ start: number; end: number; text: string }> {
  const lines: Array<{ start: number; end: number; text: string }> = [];
  let start = 0;
  for (let index = 0; index <= normalized.length; index += 1) {
    if (index !== normalized.length && normalized[index] !== "\n") continue;
    lines.push({ start, end: index + (index < normalized.length ? 1 : 0), text: normalized.slice(start, index) });
    start = index + 1;
  }
  return lines.length ? lines : [{ start: 0, end: 0, text: "" }];
}

/** Offsets refer to the LF-normalized source, including any excluded metadata. */
export function articleBlocks(markdown: string): NoteEditTarget[] {
  const lines = lineTable(markdown);
  const excluded = exclusionRanges(markdown);
  const ranges = protectedRanges(lines.map((line) => line.text));
  const protectedByStart = new Map(ranges.map((range) => [range.start, range]));
  const targets: NoteEditTarget[] = [];
  const list = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+/;
  let pending: NoteEditTarget | undefined;
  for (let i = 0; i < lines.length; i++) {
    const { text, start, end } = lines[i];
    const range = protectedByStart.get(i);
    const through = range ? lines[range.end].end : end;
    const skip = excluded.some((item) => start < item.end && through > item.start);
    if (range) {
      pending = undefined;
      if (!skip && range.closed && /^[\x60~]/.test(range.marker) && text.startsWith(range.marker)) {
        const body = markdown.slice(end, lines[range.end].start - 1);
        if (body.trim()) targets.push({ start: end, text: body, codeBlock: true, kind: "code" });
      }
      i = range.end;
      continue;
    }
    if (skip || !text.trim()) {
      pending = undefined;
    } else if (HEADING.test(text)) {
      targets.push({ start, text, kind: "heading" });
      pending = undefined;
    } else if (!pending || (pending.kind !== "list" && list.test(text))) {
      pending = { start, text, kind: list.test(text) ? "list" : "paragraph" };
      targets.push(pending);
    } else {
      pending.text = markdown.slice(pending.start, start + text.length);
    }
  }
  return targets;
}

function exclusionRanges(normalized: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const frontmatter = FRONTMATTER.exec(normalized);
  if (frontmatter) ranges.push({ start: 0, end: frontmatter[0].length });
  const lines = lineTable(normalized);
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.text === KNOWLEDGE_START) {
      let end = index;
      while (end + 1 < lines.length && lines[end].text !== KNOWLEDGE_END) end += 1;
      ranges.push({ start: line.start, end: lines[end].end });
      index = end + 1;
      continue;
    }
    if (MANAGED_CALLOUT.test(line.text) || line.text === LEGACY_RELATED || KNOWLEDGE_NOTE.test(line.text)) {
      let end = index + 1;
      while (end < lines.length && /^\s*>/.test(lines[end].text)) end += 1;
      ranges.push({ start: line.start, end: end < lines.length ? lines[end - 1].end : normalized.length });
      index = end;
      continue;
    }
    index += 1;
  }
  return ranges;
}

function wordBounded(content: string, start: number, end: number): boolean {
  const text = content.slice(start, end);
  return !(WORD.test(text[0] ?? "") && WORD.test(content[start - 1] ?? ""))
    && !(WORD.test(text.at(-1) ?? "") && WORD.test(content[end] ?? ""));
}

function openNote(original: string): NoteView {
  const map: number[] = [];
  let normalized = "";
  for (let index = 0; index < original.length; index += 1) {
    if (original[index] === "\r" && original[index + 1] === "\n") continue;
    const fromCrlf = original[index] === "\n" && original[index - 1] === "\r";
    map.push(fromCrlf ? index - 1 : index);
    normalized += original[index];
  }
  map.push(original.length);
  return { normalized, map, newline: original.includes("\r\n") ? "\r\n" : "\n" };
}

function withNewline(text: string, newline: "\n" | "\r\n"): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return newline === "\n" ? normalized : normalized.replace(/\n/g, newline);
}
