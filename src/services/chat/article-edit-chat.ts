import { t } from "../../i18n";
import { articleBlocks, codeBlockLanguage, prepareChatEdits, type EditCommit, type EditItem, type EditSkipReason, type NoteEdit, type NoteEditTarget } from "../core/note-edits";
import { CODE_BLOCK_ORDINAL, CODE_EDIT_REQUEST, locateCodeBlocks, parseCodeFormatRequest, parseOrdinal } from "./code-format-chat";
import { protectedLineIndices, protectedRanges } from "../clipping/protected-markdown";

export type { EditItem, NoteEdit };

const ARTICLE_EDIT_CHARS = 24000;
const QUESTION = /[？?]|为什么|怎么|如何|是否|是什么|吗$|对吗|好吗/;
const LEAD = "^(?:请你?|麻烦你?)?\\s*(?:帮我)?\\s*";
const POLITE_REQUEST = /^(?:(?:could|can) you\s+|(?:能不能|能否|能|可不可以|可以|方便|是否可以)\s*(?:(?:请你?|帮我)\s*|(?=.+[？?吗么]$)))/i;
const DEICTIC_CODE = /(?:这|此|该)(?:段|块|个)(?:\s*[A-Za-z0-9]+\s*)?代码/;

export function articleEditInstruction(question: string): string {
  const text = question.trim();
  if (!POLITE_REQUEST.test(text)) return text;
  return text.replace(POLITE_REQUEST, "").replace(/(?:吗|么)?[？?]$|[吗么]$/, "").trim();
}

/** Return the edit instruction when the user explicitly asks to see it first. */
export function articleEditPreviewRequest(question: string): string | null {
  const text = question.trim().replace(/[。！!？?]+$/, "");
  const prefix = /^(?:先预览(?:一下)?|先给我看看|先给我看|先别写(?:入)?|先不要写(?:入)?|别写入|不要写入)[，,:：\s]+/.exec(text);
  if (prefix) return text.slice(prefix[0].length).trim() || null;
  const suffix = /[，,；;\s]+(?:先预览(?:一下)?|先给我看看|先给我看|先别写(?:入)?|先不要写(?:入)?|不要写入|别写入|只(?:给我看|预览))(?:[，,；;\s]+(?:先别写(?:入)?|先不要写(?:入)?|不要写入|别写入))?$/.exec(text);
  return suffix ? text.slice(0, suffix.index).trim() || null : null;
}

export function isArticleEditQuestion(question: string): boolean {
  const text = question.trim();
  return /^(?:为什么|什么是|请解释|解释一下|请问[，,\s]*(?:为什么|什么是))/.test(text)
    || /(?:算是|应该是|是不是)(?:一个|个)?代码块(?:吧|吗)?[？?。]?\s*$/.test(text);
}

/**
 * A direct instruction to change the open article.
 */
export function isArticleEditRequest(question: string): boolean {
  const text = articleEditInstruction(question).replace(/[。！!]+$/, "");
  if (!text || text.length > 800 || QUESTION.test(text)) return false;
  if (/^(?:我(?:觉得|认为|建议)|建议|如果|假如|假设|不要|先不要|别)/.test(text)) return false;
  if (/过时|时效|outdated/i.test(text) && /检查|check|review/i.test(text)) return false;
  if ((/代码/.test(text) && CODE_EDIT_REQUEST.test(text)) || /(?:拼错了|有误).{0,30}(?:改成|更正为|换成)/.test(text)) return true;
  if (new RegExp(`${LEAD}(?:把|将).{1,200}(?:改成|换成|替换成|改为|删掉|删除|去掉|改短|改长|改得|简化|重写|润色)`).test(text)) return true;
  if (new RegExp(`${LEAD}(?:修改|改写|重写|替换|删掉|删除|去掉|润色|精简)(?:一下|下)?`).test(text)) return true;
  if (new RegExp(`${LEAD}改(?:一下|下)(?:这|本)?(?:篇文章|文章|这段|这一段|这段话|标题|开头|结尾|原文|句子|表述|说法)`).test(text)) return true;
  if (new RegExp(`${LEAD}(?:在|往|给).{0,80}(?:加上|添加|插入|补充)`).test(text)) return true;
  if (new RegExp(`${LEAD}(?:更新.{1,150}(?:到|进)|(?:补充|添加|插入|写入|写进).{0,150})(?:文章|原文|笔记)`).test(text)) return true;
  if (new RegExp(`${LEAD}(?:优化|调整)(?:一下|下)?(?:这|本)?(?:篇文章|文章|这段|这一段|这段话|标题|开头|结尾|原文)`).test(text)) return true;
  if (/^(?:please\s+)?(?:change|replace|rewrite|delete|remove|shorten|edit)\b/i.test(text)) return true;
  return false;
}

/** Explicit consent to apply the suggestion attached to the previous turn. */
export function isEditOfferAccepted(reply: string): boolean {
  const text = reply.trim().replace(/[。！!.]+$/, "");
  return /^(?:同意|更新(?:原文|文章)?|按建议更新|写(?:吧|进去|进文章)|update(?: the (?:article|note))?|apply(?: the)? suggestions?)$/i.test(text);
}

/** The model only sees this excerpt. `before` is still matched against the full note. */
export function articleForEdit(article: string, instruction: string): { text: string; truncated: boolean } {
  if (article.length <= ARTICLE_EDIT_CHARS) return { text: article, truncated: false };
  const parts = [article.slice(0, 8000)];
  const seen: number[] = [];
  for (const match of instruction.matchAll(/[「“"'`](\S[^」”"'`\n]{0,179})[」”"'`]/g)) {
    const at = article.indexOf(match[1]);
    if (at < 0 || article.indexOf(match[1], at + 1) >= 0) continue;
    const start = Math.max(0, at - 1200);
    if (seen.some((item) => Math.abs(item - start) < 2000)) continue;
    seen.push(start);
    parts.push(article.slice(start, start + 5000));
    if (parts.join("").length >= ARTICLE_EDIT_CHARS) break;
  }
  return { text: parts.join("\n\n[...]\n\n"), truncated: true };
}

/** Select whole blocks. Send a single ordered excerpt so the model can choose which ones to edit. */
function articleContext(blocks: NoteEditTarget[], instruction: string) {
  const cost = (block: NoteEditTarget) => block.text.length + 48;
  if (!blocks.length) return { error: t("articleEditNone") };
  if (blocks.reduce((n, block) => n + cost(block), 0) <= ARTICLE_EDIT_CHARS) return { targets: blocks };
  const chosen = new Set<number>();
  let budget = ARTICLE_EDIT_CHARS;
  const add = (index: number) => {
    const block = blocks[index];
    if (!block || chosen.has(index) || cost(block) > budget) return;
    chosen.add(index);
    budget -= cost(block);
  };
  const quotes = [...instruction.matchAll(/[「“"'\x60]([^」”"'\x60\n]{1,180})[」”"'\x60]/g)].map((hit) => hit[1]);
  // An oversized paragraph cannot be sent as a whole replacement. Scope the
  // existing selection editor to the quoted passage instead of replacing a cut-off block.
  for (const quote of quotes) {
    const hits = blocks.filter((block) => block.text.includes(quote));
    if (hits.length !== 1 || hits[0].kind !== "paragraph" || cost(hits[0]) <= ARTICLE_EDIT_CHARS) continue;
    const block = hits[0];
    const at = block.text.indexOf(quote);
    if (block.text.indexOf(quote, at + 1) !== -1) return { error: t("articleEditAmbiguous") };
    const from = Math.max(0, at - 1200);
    return { targets: [{ start: block.start + from, text: block.text.slice(from, at + quote.length + 1200) }], truncated: true };
  }
  let heading = -1;
  const matches: number[] = [];
  blocks.forEach((block, index) => {
    if (block.kind === "heading") heading = index;
    const title = block.kind === "heading" && block.text.replace(/^#+\s*/, "").trim();
    if (quotes.some((quote) => block.text.includes(quote)) || (title && instruction.includes(title))) {
      add(index);
      add(heading);
      matches.push(index);
    }
  });
  for (const index of matches) {
    add(index + 1);
    add(index - 1);
    add(index + 2);
  }
  add(0);
  add(blocks.length - 1);
  blocks.forEach((_, index) => add(index));
  const targets = blocks.filter((_, index) => chosen.has(index));
  return targets.length ? { targets, truncated: true } : { error: t("articleEditMissingLong") };
}

export function articleEditTargets(article: string, instruction: string, selection?: NoteEditTarget):
  { targets: NoteEditTarget[]; truncated?: boolean } | { error: string } {
  const markdown = article.replace(/\r\n/g, "\n");
  const lines = markdown.split("\n");
  const ranges = protectedRanges(lines);
  let offset = 0;
  const offsets = lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
  if (selection) {
    const text = selection.text.replace(/\r\n/g, "\n");
    if (!markdown.startsWith(text, selection.start)) return { error: t("articleEditMissing") };
    const end = selection.start + text.length;
    const block = ranges.find(({ start, end: last, marker, closed }) => closed && /^[`~]/.test(marker)
      && offsets[start] <= selection.start && end <= (offsets[last + 1] ?? markdown.length));
    if (!block) return { targets: [{ start: selection.start, text }] };
    const start = Math.max(selection.start, offsets[block.start + 1]);
    const bodyEnd = Math.min(end, offsets[block.end] - 1);
    if (bodyEnd <= start) return { error: t("codeFormatEmpty") };
    return { targets: [{ start, text: markdown.slice(start, bodyEnd),
      codeBlock: start === offsets[block.start + 1] && bodyEnd === offsets[block.end] - 1 }] };
  }
  const heading = /[「“`]([^」”`\n]+)[」”`]\s*(?:一节|章节|小节)/.exec(instruction)?.[1];
  const sectionNumber = /第\s*(\d+|[一二三四五六七八九十]{1,3})\s*节/.exec(instruction)?.[1];
  const protectedLines = protectedLineIndices(ranges);
  const headings = lines.flatMap((line, index) => {
    const match = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    return match && !protectedLines.has(index) ? [{ index, depth: match[1].length, title: match[2].trim() }] : [];
  });
  const sections = headings.filter(({ depth }) => depth === 2);
  const named = heading ? headings.filter(({ title }) => title === heading) : [];
  if (heading && named.length !== 1) return { error: named.length ? t("articleEditAmbiguous") : t("articleEditMissing") };
  const matched = named[0] ?? (sectionNumber ? sections[parseOrdinal(sectionNumber) - 1] : undefined);
  if (sectionNumber && !matched) return { error: t("articleEditMissing") };
  const next = matched && headings.find(({ index, depth }) => index > matched.index && depth <= matched.depth);
  const ordinal = CODE_BLOCK_ORDINAL.exec(instruction);
  const formatClause = ordinal
    ? instruction.slice(0, ordinal.index + ordinal[0].length)
    : instruction.split(/[，,；;。]|并且|并同步|顺便/)[0].replace(/(代码(?:块|段|片段)?)[里中](?:面)?的?(?:错误|问题|bug).*$/i, "$1");
  const scope = parseCodeFormatRequest(formatClause);
  if (ordinal || scope || DEICTIC_CODE.test(instruction)) {
    const section = matched ? undefined : (DEICTIC_CODE.test(instruction) ? undefined : scope?.section);
    const index = ordinal ? parseOrdinal(ordinal[1]) : scope?.index;
    const located = locateCodeBlocks(markdown, { section, index: matched ? undefined : index });
    if (located.error === "section") return { error: t("codeFormatNoSection", { section: section ?? "" }) };
    if (located.error === "ambiguous") return { error: t("codeFormatAmbiguousSection", { section: section ?? "" }) };
    if (located.error === "index") return { error: t("codeFormatNoIndex", { index: index ?? 0 }) };
    let blocks = matched ? located.blocks.filter(({ candidate }) =>
      candidate.startLine > matched.index && (!next || candidate.startLine < next.index)) : located.blocks;
    if (matched && index !== undefined) {
      const block = blocks[index - 1];
      if (!block) return { error: t("codeFormatNoIndex", { index }) };
      blocks = [block];
    }
    if (!blocks.length) return { error: t("codeFormatEmpty") };
    if (index === undefined && DEICTIC_CODE.test(instruction) && blocks.length > 1) return { error: t("articleEditSelectCode") };
    const targets = blocks.map(({ candidate }) => ({ start: offsets[candidate.startLine + 1], text: candidate.content, codeBlock: true }));
    // For a joint request, include adjacent prose but never widen the set of requested code blocks.
    if (/(?:正文|段落|解释|说明|文字|列表|标题)/.test(instruction.slice(formatClause.length))) {
      const selected = new Set(targets.map(({ start }) => start));
      const all = articleBlocks(markdown);
      const nearby = all.filter((block, i) => {
        if (matched && (block.start < offsets[matched.index] || (next && block.start >= offsets[next.index]))) return false;
        if (block.codeBlock) return selected.has(block.start);
        if (block.kind === "heading" && selected.has(all[i - 1]?.start) && !selected.has(all[i + 1]?.start)) return false;
        return selected.has(all[i - 1]?.start) || selected.has(all[i + 1]?.start);
      });
      return articleContext(nearby, instruction);
    }
    return { targets };
  }
  const blocks = articleBlocks(markdown);
  // A section can be the insertion reference without restricting edits to its body.
  if (!matched || /^(?:请(?:帮我)?|帮我)?\s*(?:在|往|给).{0,100}(?:之前|前面|之后|后面|节后|节前)/.test(instruction)) {
    return articleContext(blocks, instruction);
  }
  return articleContext(blocks.filter(({ start }) => start >= offsets[matched.index] && (!next || start < offsets[next.index])), instruction);
}

const SKIP_REASON = {
  missing: "articleEditReasonMissing",
  ambiguous: "articleEditReasonAmbiguous",
  paragraph: "articleEditReasonParagraph",
  conflict: "articleEditReasonConflict",
  span: "articleEditReasonSpan",
  protected: "articleEditReasonProtected"
} as const satisfies Record<EditSkipReason, string>;

export function readArticleEdits(payload: unknown): NoteEdit[] | null {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { edits?: unknown }).edits)) return null;
  const edits: NoteEdit[] = [];
  for (const item of (payload as { edits: unknown[] }).edits) {
    const edit = readEdit(item);
    if (!edit) continue;
    edits.push(edit);
    if (edits.length >= 8) break;
  }
  return edits;
}

export function chatEdits(original: string, edits: readonly unknown[], targets?: readonly NoteEditTarget[]): ReturnType<typeof prepareChatEdits> {
  const normalized: NoteEdit[] = [];
  for (const item of edits) {
    const edit = readEdit(item);
    if (edit) normalized.push(edit);
  }
  return prepareChatEdits(original, normalized, targets);
}

export function groupArticleEditPreview(items: EditItem[]): EditItem[] {
  const grouped: EditItem[] = [];
  const byScope = new Map<NonNullable<NoteEdit["scope"]>, EditItem>();
  for (const item of items) {
    const scope = item.edits[0]?.scope;
    const group = scope && byScope.get(scope);
    if (group) {
      group.edits.push(...item.edits);
      continue;
    }
    const copy = { ...item, edits: [...item.edits] };
    if (scope) byScope.set(scope, copy);
    grouped.push(copy);
  }
  return grouped;
}

export function renderArticleEditReview(items: EditItem[]): string {
  const sections = items.map(({ edits }, index) => {
    const number = `**${index + 1}**`;
    if (!edits.length) return number;
    if (edits.length === 1) return `${number} · ${renderEdit(edits[0])}`;
    return [`${number} · ${t("articleEditGroup", { count: edits.length })}`, ...edits.map(renderEdit)].join("\n\n");
  });
  const ask = items.length === 1 ? t("articleEditAskOne") : t("articleEditAsk");
  return [sections.join("\n\n---\n\n"), ask].join("\n\n");
}

export function renderArticleEditResult(commit: EditCommit, remaining: EditItem[], writtenCount = commit.written.length): string {
  const parts: string[] = [];
  if (writtenCount) parts.push(t("articleEditApplied", { count: writtenCount }));
  for (const skip of commit.skipped) {
    parts.push(t("articleEditSkipped", { n: skip.index + 1, reason: t(SKIP_REASON[skip.reason]) }));
  }
  if (!commit.written.length && !commit.skipped.length) parts.push(t("freshnessUnchanged"));
  if (remaining.length) parts.push(renderArticleEditReview(remaining));
  return parts.join("\n\n");
}

function readEdit(item: unknown): NoteEdit | null {
  if (!item || typeof item !== "object") return null;
  const record = item as { op?: unknown; anchor?: unknown; before?: unknown; at?: unknown; text?: unknown; after?: unknown };
  const named = record.op === "insert" || record.op === "replace" || record.op === "delete";
  if (typeof record.op === "string" && !named) return null;
  const anchor = typeof record.anchor === "string" ? record.anchor : !named && typeof record.before === "string" ? record.before : "";
  if (!anchor.trim()) return null;
  const text = typeof record.text === "string" ? record.text : !named && typeof record.after === "string" ? record.after : "";
  if (!named) {
    if (typeof record.after === "string" && !text) return { op: "delete", anchor };
    if (!text || text === anchor) return null;
    return { op: "replace", anchor, text };
  }
  if (record.op === "delete") return { op: "delete", anchor };
  if (record.op === "insert") {
    if ((record.at !== "before" && record.at !== "after") || !text.trim()) return null;
    return { op: "insert", anchor, at: record.at, text };
  }
  if (!text || text === anchor) return null;
  return { op: "replace", anchor, text };
}

function renderEdit(edit: NoteEdit): string {
  let label = edit.op === "insert" ? t("articleEditInsert") : edit.op === "delete" ? t("articleEditRemove") : t("articleEditReplace");
  if (edit.language && edit.scope) {
    const previous = codeBlockLanguage(edit.scope.snapshot, edit.scope.start);
    label += " · " + (previous || "∅") + " → " + edit.language;
  }
  const parts = [label, `**原文**\n\n${fenced(preview(edit.anchor))}`];
  if (edit.op === "delete") parts.push(`**修改后**\n\n${t("articleEditDelete")}`);
  else parts.push(`**修改后**\n\n${fenced(preview(edit.text ?? ""))}`);
  return parts.join("\n\n");
}

function preview(value: string): string {
  return value.length > 1500 ? `${value.slice(0, 1500)}\n…` : value;
}

function fenced(value: string): string {
  const longest = value.match(/`+/g)?.reduce((length, run) => Math.max(length, run.length), 0) ?? 0;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${value}\n${fence}`;
}
