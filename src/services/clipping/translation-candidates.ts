import { isConfidentChinese, translationProse } from "./translation-language";
import { protectedLineIndices, protectedRanges } from "./protected-markdown";
import { unfencedCodeRanges } from "./formatting-candidates";

export interface TranslationCandidate {
  id: string;
  startLine: number;
  endLine: number;
  source: string;
  content: string;
}

export interface TranslationDecision {
  id: string;
  translation: string;
}

const TRANSLATION_BATCH_CHARS = 12000;
const TRANSLATION_MARKER = "<!-- knowflow-translation -->";

export function collectTranslationCandidates(content: string): TranslationCandidate[] {
  return planEnglishTranslation(content).candidates;
}

export function planEnglishTranslation(content: string, options?: { bodyOnly?: boolean }): { candidates: TranslationCandidate[]; skipReason?: string } {
  const candidates = collectParagraphCandidates(content, options);
  return { candidates, skipReason: candidates.length === 0 ? "无可翻译正文" : undefined };
}

export function collectParagraphCandidates(content: string, options?: { bodyOnly?: boolean }): TranslationCandidate[] {
  const lines = content.split("\n");
  const candidates: TranslationCandidate[] = [];
  const protectedLines = protectedLineIndices(protectedRanges(lines));
  for (const { start, end } of unfencedCodeRanges(lines, protectedLines)) {
    for (let row = start; row <= end; row += 1) protectedLines.add(row);
  }
  let inComment = false;
  const frontmatterEnd = !options?.bodyOnly && lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  let index = frontmatterEnd >= 0 ? frontmatterEnd + 1 : 0;

  while (index < lines.length) {
    if (protectedLines.has(index)) {
      index += 1;
      continue;
    }
    if (inComment || (lines[index].includes("<!--") && !lines[index].includes(TRANSLATION_MARKER))) {
      const commentStart: number = inComment ? 0 : lines[index].indexOf("<!--") + 4;
      inComment = lines[index].indexOf("-->", commentStart) < 0;
      index += 1;
      continue;
    }
    if (!isPlainParagraphLine(lines[index])) {
      const listItem = getListItemContent(lines[index]);
      if (listItem && isTranslatableProse(listItem) && !lines[index].includes(TRANSLATION_MARKER)) {
        candidates.push({
          id: `translation-${candidates.length + 1}`,
          startLine: index,
          endLine: index,
          source: lines[index],
          content: listItem
        });
      }
      index += 1;
      continue;
    }
    if (/^\s*(?:={3,}|-{3,})\s*$/.test(lines[index + 1] ?? "")) {
      index += 1;
      continue;
    }

    const startLine = index;
    while (index + 1 < lines.length && !protectedLines.has(index + 1) && isPlainParagraphLine(lines[index + 1])) index += 1;
    const endLine = index;
    const source = lines.slice(startLine, endLine + 1).join("\n");
    const paragraph = source.trim();
    if (isTranslatableProse(paragraph) && !source.includes(TRANSLATION_MARKER) && !hasManagedTranslationAfter(lines, endLine)) {
      candidates.push({
        id: `translation-${candidates.length + 1}`,
        startLine,
        endLine,
        source,
        content: paragraph
      });
    }
    index += 1;
  }
  return candidates;
}

export function batchTranslationCandidates(candidates: TranslationCandidate[]): TranslationCandidate[][] {
  const batches: TranslationCandidate[][] = [];
  let batch: TranslationCandidate[] = [];
  let chars = 0;
  for (const candidate of candidates) {
    if (batch.length > 0 && chars + candidate.content.length > TRANSLATION_BATCH_CHARS) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(candidate);
    chars += candidate.content.length;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export function applyTranslationDecisions(
  content: string,
  candidates: TranslationCandidate[],
  decisions: TranslationDecision[]
): string {
  const lines = content.split("\n");
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const accepted = decisions
    .map((decision) => ({ decision, candidate: byId.get(decision.id) }))
    .filter((item): item is { decision: TranslationDecision; candidate: TranslationCandidate } =>
      Boolean(item.candidate) && isValidTranslation(item.decision.translation)
    )
    .sort((a, b) => b.candidate.startLine - a.candidate.startLine);

  const used = new Set<string>();
  for (const { decision, candidate } of accepted) {
    if (used.has(candidate.id)) continue;
    used.add(candidate.id);
    const current = lines.slice(candidate.startLine, candidate.endLine + 1).join("\n");
    if (current !== candidate.source) continue;
    lines[candidate.endLine] = appendInlineTranslation(lines[candidate.endLine], decision.translation.trim());
  }
  return lines.join("\n");
}

function isPlainParagraphLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || (trimmed.startsWith("%%") && trimmed.endsWith("%%"))) return false;
  if (/^(?: {4}|\t)/.test(line) || (line.includes("<!--") && !line.includes(TRANSLATION_MARKER))) return false;
  return !/^(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\||!\[|\[\[|<|---+$|\$\$)/.test(trimmed);
}

function getListItemContent(line: string): string | null {
  const match = line.match(/^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/);
  return match?.[1]?.trim() || null;
}

function isTranslatableProse(value: string): boolean {
  const prose = translationProse(value);
  if (!/\p{L}/u.test(prose)) return false;
  return !isConfidentChinese(prose);
}

function hasManagedTranslationAfter(lines: string[], endLine: number): boolean {
  let index = endLine + 1;
  while (index < lines.length && !lines[index].trim()) index += 1;
  while (index < lines.length && isPlainParagraphLine(lines[index])) index += 1;
  return lines[index]?.trim() === TRANSLATION_MARKER;
}

function appendInlineTranslation(line: string, translation: string): string {
  const trailingWhitespace = line.match(/\s*$/)?.[0] ?? "";
  const body = trailingWhitespace ? line.slice(0, -trailingWhitespace.length) : line;
  return `${body}（${translation}） ${TRANSLATION_MARKER}${trailingWhitespace}`;
}

function isValidTranslation(value: string): boolean {
  return invalidTranslationReason(value) === null;
}

export function invalidTranslationReason(value: unknown): string | null {
  if (typeof value !== "string") return "translation 必须为字符串";
  const translation = value.trim();
  if (!translation) return "译文为空";
  if (translation.length > 12000) return "译文过长（超过 12000 字符）";
  if (!/[\u3400-\u9fff]/.test(translation)) return "译文不含中文";
  if (/[\r\n]/.test(value)) return "译文包含换行";
  if (translation.includes(TRANSLATION_MARKER)) return "译文包含内部标记";
  if (/```|~~~/.test(translation)) return "译文包含代码围栏";
  return null;
}
