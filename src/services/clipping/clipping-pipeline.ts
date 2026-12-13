import { Notice, TFile, normalizePath, parseYaml } from "obsidian";
import type { App } from "obsidian";
import { t } from "../../i18n";
import type { ChatUsage, KnowFlowSettings } from "../../types";
import type { AiService } from "../ai/ai-service";
import { protectedRanges } from "./protected-markdown";
import { cleanupPromotionalNoise, removeCodeWatermarkLines } from "./cleanup-rules";
import {
  applyFormattingEdits,
  batchFormattingCandidates,
  collectClippedCodeCandidates,
  collectCodeCandidates,
  matchFormattingBatch,
  normalizeOrphanBoldTriplet,
  planCodeFormatting,
  repairBoldFlankingLine,
  trimCodeFenceBody,
  type FormattingCandidate
} from "./formatting-candidates";
import {
  applyArticleFrontmatter, changedFrontmatterFields, fillEmptyNoteProperties, splitFrontmatter, updateFrontmatterCategory
} from "./frontmatter-rules";
import { NoteOperationCoordinator } from "../core/note-operation-coordinator";
import { SkillStore } from "../core/skill-store";
import { SkillRunner } from "../core/skill-runner";
import { formatPromptBlocks, promptFenceStarts } from "./prompt-blocks";
import { escapeLiteralHtmlTags } from "./literal-html";
import { restoreDetachedLists } from "./detached-lists";
import { repairTableDividers, renumberOrderedLists } from "./reading-structure";
import { prettyJsonBlock, removeClipperFenceSpacing, repairClippedYaml } from "./clipped-code";
import { planImageRepairs, saveImageRepairs } from "./repair-images";
import { inspectClippingOutput } from "./repair-validator";
import { KnowledgeStore } from "../core/store";
import {
  applyTranslationDecisions,
  planEnglishTranslation
} from "./translation-candidates";
import { applyHeadingEdits, buildHeadingInput, headingProtectedLines, shouldStripHeadingNumbers, stripHeadingNumbers } from "./heading-structure";

export const CLIPPING_PIPELINE_STEPS = ["文章样式梳理", "整理标题结构", "格式化代码块", "整理图片", "英文翻译", "补全 Frontmatter"] as const;
const [formatStep, headingStep, codeStep, imageStep, translationStep, propertyStep] = CLIPPING_PIPELINE_STEPS;
const FORMAT_CONFIRM_CONCURRENCY = 3;

export const ARTICLE_CATEGORIES = [
  "人工智能",
  "知识积累",
  "操作系统",
  "常用工具",
  "算法分析",
  "系统架构",
  "编程语法",
  "项目管理",
  "工作相关",
  "奇思妙想",
  "论文相关",
  "休闲时光"
];

export class ClippingPipeline {
  constructor(
    private app: App,
    private settings: KnowFlowSettings,
    private store: KnowledgeStore,
    private ai: AiService,
    private noteOperations: NoteOperationCoordinator,
    private skills = new SkillRunner(new SkillStore(app.vault), app.vault)
  ) {}

  updateSettings(settings: KnowFlowSettings): void {
    this.settings = settings;
  }

  async process(
    file: TFile,
    onProgress?: (step: string, status: "active" | "completed" | "skipped", info?: string) => void
  ): Promise<void> {
    const path = file.path;
    return this.noteOperations.runExclusive(path, async () => {
      if (file.path !== path) throw new Error("文章已移动，请重新执行整理。");
      // The built-in clipping skill duplicates the heading-specific reference, so only the user's
      // own vault rules are worth injecting. No override means no skill text in the heading request.
      const override = await this.skills.clippingOverride();
      return this.processExclusive(file, override ?? "", onProgress);
    });
  }

  private async processExclusive(
    file: TFile,
    instructions: string,
    onProgress?: (step: string, status: "active" | "completed" | "skipped", info?: string) => void
  ): Promise<void> {
    const report = async (
      step: string,
      status: "active" | "completed" | "skipped" = "active",
      info?: string
    ): Promise<void> => {
      onProgress?.(step, status, info);
      await Promise.resolve();
    };

    const createdAttachments: TFile[] = [];
    let noteWritten = false;
    // Per-stage usage makes prompt trimming measurable instead of estimated.
    const usage = new Map<string, { requests: number; promptTokens: number; completionTokens: number; estimated: number }>();
    const meter = (stage: string) => (item: ChatUsage): void => {
      const entry = usage.get(stage) ?? { requests: 0, promptTokens: 0, completionTokens: 0, estimated: 0 };
      entry.requests += 1;
      entry.promptTokens += item.promptTokens;
      entry.completionTokens += item.completionTokens;
      if (item.estimated) entry.estimated += 1;
      usage.set(stage, entry);
    };
    const logUsage = (): void => {
      if (usage.size) console.info("KnowFlow: clipping token usage", { path: file.path, stages: Object.fromEntries(usage) });
    };
    try {
      const sourcePath = file.path;
      await report(formatStep);
      const original = await this.app.vault.read(file);
      const title = file.basename;
      const { frontmatter, body } = splitFrontmatter(original);
      if (frontmatter === null && /^(?:\uFEFF)?---[ \t]*\r?\n[^#:\s][^:\r\n]*:(?:[ \t]|\r?\n|$)/.test(original)) {
        throw new Error("Frontmatter 缺少独立的结束行，原文已保留。");
      }
      this.assertReadableBody(body);
      const prompts = formatPromptBlocks(body);
      const cleanedBody = mapUnprotectedMarkdown(prompts.content, cleanupPromotionalNoise);
      const literalHtml = escapeLiteralHtmlTags(cleanedBody);
      let formatted = repairTableDividers(this.organizeMarkdownStyle(restoreDetachedLists(literalHtml.content)));
      const removedNoise = prompts.content.split("\n").length - cleanedBody.split("\n").length;
      const formatChanges = removedNoise + literalHtml.escaped + prompts.wrapped;
      await report(formatStep, "completed", formatChanges > 0 ? `修改了 ${formatChanges} 处` : undefined);

      await report(headingStep);
      // Heading edits never add or remove lines. Reuse the original boundaries for both cleanup passes.
      const protectedLines = headingProtectedLines(formatted);
      const headings = await this.restoreHeadings(title, formatted, protectedLines, instructions, meter(headingStep));
      // Ordered-list markers are normalized only now: `一、背景` must still look like a section when headings are judged.
      // Numbering is a preference, not a plugin probe: keep the article's numbers unless the
      // user asked for clean headings and lets an auto-numbering plugin redo them.
      const numbered = shouldStripHeadingNumbers(this.settings.stripHeadingNumbers)
        ? stripHeadingNumbers(headings.content, protectedLines)
        : headings.content;
      formatted = this.normalizeOrderedListMarkers(numbered, protectedLines);
      await report(headingStep, headings.applied > 0 ? "completed" : "skipped", headings.info);

      await report(codeStep);
      const confirmation = await this.confirmCandidates(formatted, meter(codeStep));
      const codeBlocks = this.formatCodeBlocks(confirmation.content);
      formatted = codeBlocks.content;
      let text = this.normalizeFinalBody(formatted);
      const codeChanges = confirmation.changed + codeBlocks.changed;
      const codeNotes = [...confirmation.notes];
      if (codeChanges > 0) codeNotes.unshift(`修改了 ${codeChanges} 处`);
      if (!codeNotes.length) codeNotes.push(codeBlocks.seen > 0 ? "代码块无需修改" : "没有代码块");
      await report(codeStep, codeChanges > 0 ? "completed" : "skipped", codeNotes.join("；"));

      await report(imageStep);
      const imageTask = planImageRepairs(this.app, sourcePath, text, clippingSourceUrl(frontmatter));
      let imagePlan: Awaited<ReturnType<typeof planImageRepairs>> | undefined;
      let imageWarnings: string | undefined;
      const finishImagePlan = async (): Promise<Awaited<ReturnType<typeof planImageRepairs>>> => {
        if (imagePlan) return imagePlan;
        imagePlan = await imageTask;
        imageWarnings = imagePlan.unavailable ? `${imagePlan.unavailable} 张图片无法恢复，保留原链接` : undefined;
        if (imagePlan.repairs.length === 0 && !imagePlan.unavailable) {
          await report(imageStep, "skipped", "图片无需整理");
        } else {
          await report(imageStep, "completed", imagePlan.repairs.length
            ? [`找到 ${imagePlan.repairs.length} 张失效图片的替代路径或原图`, imageWarnings].filter(Boolean).join("；")
            : imageWarnings);
        }
        return imagePlan;
      };

      const translationPlan = planEnglishTranslation(text, { bodyOnly: true });
      let translationWarning: string | undefined;
      let propertyTask: Promise<Awaited<ReturnType<ClippingPipeline["proposeNoteProperties"]>>> | undefined;
      if (translationPlan.skipReason) {
        await report(translationStep, "skipped", translationPlan.skipReason);
      } else {
        await finishImagePlan();
        await report(translationStep);
        const { translations, untranslated } = await this.ai.translateEnglishParagraphs(
          title, translationPlan.candidates, meter(translationStep)
        );
        text = this.normalizeFinalBody(applyTranslationDecisions(text, translationPlan.candidates, translations));
        if (untranslated.length) {
          const excerpts = untranslated.slice(0, 3).map(({ candidate, reason }) => {
            const excerpt = candidate.content.replace(/\s+/g, " ").slice(0, 60);
            return `「${excerpt}」${reason}`;
          });
          translationWarning = `${untranslated.length} 段未更新，已保留原文（${excerpts.join("；")}${untranslated.length > excerpts.length ? "；其余省略" : ""}）`;
        }
        const translationInfo = translationWarning ?? (translations.length ? undefined : "无可翻译正文");
        await report(translationStep, translations.length ? "completed" : "skipped", translationInfo);
      }

      propertyTask = this.proposeNoteProperties(title, text, meter(propertyStep));
      const resolvedImagePlan = await finishImagePlan();
      await report(propertyStep);
      const repaired = await saveImageRepairs(this.app, sourcePath, text, resolvedImagePlan.repairs, createdAttachments);
      const promptCoverage = formatPromptBlocks(repaired.content);
      if (promptCoverage.wrapped || promptCoverage.bodies.length !== prompts.bodies.length
        || promptCoverage.bodies.some((promptBody, index) => promptBody !== prompts.bodies[index])) {
        throw new Error("整理后的提示词围栏覆盖不完整，原文已保留。");
      }
      const template = await this.readTemplateFrontmatter();
      const data = { title, today: window.moment().format("YYYY-MM-DD") };
      const proposal = await propertyTask;

      let filled: string[] = [];
      let warnings: string[] = [];
      await this.app.vault.process(file, (current) => {
        const snapshot = splitFrontmatter(current);
        if (snapshot.body !== body || file.path !== sourcePath) {
          throw new Error("文章在修复期间被修改或移动，请重新执行。");
        }
        const preserve = changedFrontmatterFields(frontmatter, snapshot.frontmatter);
        const withFrontmatter = applyArticleFrontmatter(repaired.content, current, template, data, preserve);
        const properties = fillEmptyNoteProperties(withFrontmatter, proposal, {
          replaceExisting: true,
          preserve,
          // A missing or rejected description says nothing about the note: keep what it had.
          keepExistingDescription: !proposal?.description || proposal.descriptionRejected
        });
        warnings = inspectClippingOutput(this.app, sourcePath, original, properties.content, repaired.targets);
        if (imageWarnings) warnings.push(imageWarnings);
        filled = properties.filled;
        return properties.content;
      });
      noteWritten = true;

      await this.store.recordPipelineSuccess({
        path: file.path,
        status: "processed",
        updatedAt: new Date().toISOString()
      });
      const propertyInfo = [filled.length ? `已更新${filled.join("、")}` : undefined, warnings.length ? warnings.join("；") : undefined]
        .filter(Boolean).join("；") || undefined;
      await report(propertyStep, "completed", propertyInfo);
      const imageResult = repaired.restored ? t("imagesRestored", { count: repaired.restored }) : "";
      // Model batches that failed, rewrites that were refused and code still collapsed must reach the user,
      // otherwise "已整理" reads as "everything was checked".
      const allWarnings = [...(headings.warning ? [headings.warning] : []), ...confirmation.notes, ...warnings];
      if (translationWarning) allWarnings.push(translationWarning);
      const warningText = allWarnings.length ? t("checkWarnings", { warnings: allWarnings.join("；") }) : "";
      const headingResult = headings.applied ? t("headingsAdjusted", { count: headings.applied }) : "";
      logUsage();
      new Notice(t("organizedNotice", { headings: headingResult, images: imageResult, warnings: warningText }));
    } catch (error) {
      logUsage();
      if (!noteWritten) await Promise.allSettled(createdAttachments.map((attachment) => this.app.vault.delete(attachment)));
      await this.store.setPipelineStatus({
        path: file.path,
        status: "failed",
        updatedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  async moveToCategory(file: TFile, category: string): Promise<TFile> {
    return this.noteOperations.runExclusive(file.path, () => this.moveToCategoryExclusive(file, category));
  }

  private async moveToCategoryExclusive(file: TFile, category: string): Promise<TFile> {
    const targetFolder = normalizePath(`${this.settings.articlesFolder}/${category}`);
    await this.ensureCategoryFolder(targetFolder, category);

    const oldPath = file.path;
    const targetPath = normalizePath(`${targetFolder}/${file.name}`);
    if (oldPath !== targetPath) {
      if (await this.app.vault.adapter.exists(targetPath)) {
        throw new Error(`目标文件已存在：${targetPath}`);
      }
      await this.app.fileManager.renameFile(file, targetPath);
    }

    const moved = this.app.vault.getAbstractFileByPath(targetPath);
    const movedFile = moved instanceof TFile ? moved : file;
    const content = await this.app.vault.read(movedFile);
    const categorized = this.updateFrontmatterCategory(content, category);
    if (categorized !== content) await this.app.vault.modify(movedFile, categorized);

    await this.store.recordCategoryMove({ oldPath, newPath: movedFile.path });
    new Notice(t("movedTo", { category }));
    return movedFile;
  }

  private async ensureCategoryFolder(targetFolder: string, category: string): Promise<void> {
    if (await this.app.vault.adapter.exists(targetFolder)) return;
    if (!ARTICLE_CATEGORIES.includes(category)) {
      throw new Error(`目标分类目录不存在：${targetFolder}`);
    }
    await this.app.vault.createFolder(targetFolder);
  }

  private async proposeNoteProperties(title: string, content: string, onUsage: (usage: ChatUsage) => void) {
    if (typeof this.ai.proposeNoteProperties !== "function") return undefined;
    try {
      return await this.ai.proposeNoteProperties(title, content, ARTICLE_CATEGORIES, onUsage);
    } catch {
      return undefined;
    }
  }

  private assertReadableBody(body: string): void {
    const visibleText = body
      .replace(/!\[\[.*?\]\]/g, "")
      .replace(/!\[.*?\]\(.*?\)/g, "")
      .replace(/[#>*_\-\s`=[\]()]/g, "")
      .trim();
    if (visibleText.length < 20 && !/!\[\[.+?\]\]|!\[[^\]\n]*\]\(.+?\)/.test(body)) {
      throw new Error("当前剪藏正文过短，可能是 Web Clipper 只保存了 Frontmatter。");
    }
  }

  private async restoreHeadings(
    title: string,
    content: string,
    protectedLines: Map<number, string>,
    instructions: string,
    onUsage: (usage: ChatUsage) => void
  ): Promise<{ content: string; applied: number; info?: string; warning?: string }> {
    if (typeof this.ai.restoreHeadingStructure !== "function") return { content, applied: 0 };
    const input = buildHeadingInput(content, protectedLines);
    if ("skipped" in input) {
      return { content, applied: 0, info: `${input.skipped}，标题保持原样`, warning: `标题结构未整理（${input.skipped}）` };
    }
    let edits: unknown[];
    try {
      edits = await this.ai.restoreHeadingStructure(title, input, instructions, onUsage);
    } catch {
      return { content, applied: 0, info: "模型调用失败，标题保持原样", warning: "标题结构模型调用失败，已保留原标题" };
    }
    const result = applyHeadingEdits(content, input, edits);
    const adjusted = result.applied ? t("headingsAdjusted", { count: result.applied }) : "";
    const warning = result.rejected ? t("headingEditsSkipped", { count: result.rejected }) : undefined;
    const info = (adjusted + (warning ?? "")).trim() || "标题无需调整";
    return { content: result.content, applied: result.applied, info, warning };
  }

  private normalizeOrderedListMarkers(content: string, protectedLines: ReadonlyMap<number, string>): string {
    const lines = content.split("\n").map((line, index) => protectedLines.has(index) ? line : line
      .replace(/^(\s*)(\d+)[、)]\s+/g, "$1$2. ")
      .replace(/^(\s*)([一二三四五六七八九十]+)[、.]\s+/g, (_match, indent, number) => `${indent}${chineseToArabic(number)}. `)
    );
    // Clipped lists often repeat `1.`; store the numbers the reader will see.
    return renumberOrderedLists(lines, (index) => protectedLines.has(index)).join("\n");
  }

  private async confirmCandidates(
    content: string,
    onUsage: (usage: ChatUsage) => void
  ): Promise<{ content: string; changed: number; notes: string[] }> {
    const candidates = collectUncertainCandidates(content);
    if (candidates.length === 0) return { content, changed: 0, notes: [] };
    const { local: decisions, model } = planCodeFormatting(candidates);
    const batches = batchFormattingCandidates(model, { maxChars: 8000, maxItems: 8 });
    let failedBatches = 0;
    let ignoredDecisions = 0;
    let missingCandidates = 0;
    let nextBatch = 0;
    const workers = Array.from({ length: Math.min(FORMAT_CONFIRM_CONCURRENCY, batches.length) }, async () => {
      while (nextBatch < batches.length) {
        const batch = batches[nextBatch];
        nextBatch += 1;
        try {
          const matched = matchFormattingBatch(batch, await this.ai.confirmFormatting(batch, onUsage));
          ignoredDecisions += matched.unknown;
          missingCandidates += matched.unresolved;
          decisions.push(...matched.decisions);
        } catch {
          // A failed batch keeps its original text; it is reported below so it is not mistaken for "nothing to fix".
          failedBatches += 1;
        }
      }
    });
    await Promise.all(workers);
    const edited = applyFormattingEdits(content, candidates, decisions, { allowCodeCorrections: true });
    if (edited.reformats.size) {
      const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
      // Log only sizes, never the code itself: the note may contain secrets.
      console.info("KnowFlow: clipping code corrections", [...edited.reformats].map(([id, after]) => ({
        id,
        beforeChars: (byId.get(id)?.content ?? "").length,
        afterChars: after.body.length
      })));
    }
    const stillMangled = collectCodeCandidates(edited.content).fencedCode.filter((candidate) => candidate.needsReformat).length;
    const notes = [
      failedBatches ? `${failedBatches} 批模型确认失败` : "",
      ignoredDecisions ? `${ignoredDecisions} 处模型返回的编号不属于本批，已忽略` : "",
      missingCandidates ? `${missingCandidates} 个代码块未收到可用结果，已保留原文` : "",
      edited.rejectedReformats ? `${edited.rejectedReformats} 处代码块未收到可写入的完整代码，已保留原文` : "",
      stillMangled ? `还有 ${stillMangled} 个代码块疑似未恢复排版` : ""
    ].filter(Boolean);
    return { content: edited.content, changed: edited.applied, notes };
  }

  private organizeMarkdownStyle(content: string): string {
    return mapUnprotectedMarkdown(content, (plain) => {
      const cleaned = stripOrphanBoldDelimiters(normalizeOrphanBoldTriplet(plain))
        .replace(/\u00a0/g, " ")
        .replace(/(^|\n)\s*\*\*\s*(\n|$)/g, "$1$2");
      return cleaned.split("\n").map((line) => {
        let next = normalizeListIndent(line)
          .replace(/\t/g, "  ")
          .replace(/^(\s*)•\s+/g, "$1- ")
          .replace(/\*\*\*\*([^*\n]+)\*\*\*\*/g, "**$1**")
          .replace(/\*\*(.+?)\*\*\*\*/g, "**$1**")
          .replace(/\*\*\*\*(.+?)\*\*/g, "**$1**")
          .replace(/[ \t]+$/g, "");
        next = repairBoldFlankingLine(next);
        next = next.replace(/^\s+\|(\s*:?-{3,}:?\s*\|.*)$/g, "|$1");
        return next;
      }).join("\n");
    });
  }

  private formatCodeBlocks(content: string): { content: string; changed: number; seen: number } {
    const lines = content.split("\n");
    const ranges = protectedRanges(lines);
    const prompts = promptFenceStarts(lines, ranges);
    let changed = 0;
    let seen = 0;
    for (const range of ranges.reverse()) {
      const { start, end, marker, closed } = range;
      if (prompts.has(start) || !closed || marker !== "```" || !lines[start].startsWith(marker) || lines[end] !== marker) continue;
      const raw = lines.slice(start + 1, end).join("\n");
      const rawLanguage = lines[start].slice(marker.length);
      if (rawLanguage.trim().split(/\s+/).length > 1) continue;
      seen += 1;
      const language = rawLanguage.trim().split(/\s+/)[0] ?? "";
      const unmarked = removeCodeWatermarkLines(raw)
        .replace(/^\s*(体验AI代码助手|代码解读复制代码)\s*$/gm, "")
        .replace(/^\s*(In \[\d+\]:|Out\[\d+\]:)\s*$/gm, "");
      const cleaned = /^(?:yaml|yml)$/i.test(language)
        ? repairClippedYaml(unmarked, parseYaml)
        : prettyJsonBlock(removeClipperFenceSpacing(unmarked, language), language);
      if (cleaned === raw) continue;
      lines.splice(start + 1, end - start - 1, ...trimCodeFenceBody(cleaned).split("\n"));
      changed += 1;
    }
    return { content: lines.join("\n"), changed, seen };
  }

  private normalizeFinalBody(content: string): string {
    return mapUnprotectedMarkdown(content, (plain) => plain
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n"))
      .trim() + "\n";
  }

  private async readTemplateFrontmatter(): Promise<string> {
    const path = normalizePath(this.settings.templatePath);
    if (!path || !(await this.app.vault.adapter.exists(path))) return "";
    return this.app.vault.adapter.read(path);
  }

  private updateFrontmatterCategory(content: string, category: string): string {
    return updateFrontmatterCategory(content, category);
  }
}

function collectUncertainCandidates(content: string): FormattingCandidate[] {
  const code = collectCodeCandidates(content);
  // High-confidence unfenced code is confirmed by the model too; `autoLanguage` is only a hint.
  const possible = code.possibleCode
    .map((candidate, index) => ({ ...candidate, id: `code-${index + 1}` }));
  const fenced = code.fencedCode.map((candidate, index) => ({ ...candidate, id: `fence-${index + 1}` }));
  const clipped = collectClippedCodeCandidates(content).map((candidate, index) => ({ ...candidate, id: `clip-${index + 1}` }));
  return [...possible, ...fenced, ...clipped];
}

function clippingSourceUrl(frontmatter: string | null): string | undefined {
  if (!frontmatter) return undefined;
  try {
    const properties: unknown = parseYaml(frontmatter);
    if (!properties || typeof properties !== "object") return undefined;
    const values = properties as Record<string, unknown>;
    return [values["网址"], values.url, values.source].find((value): value is string => typeof value === "string" && /^https?:\/\//i.test(value.trim()))?.trim();
  } catch {
    return undefined;
  }
}

function mapUnprotectedMarkdown(content: string, mapper: (block: string) => string): string {
  const lines = content.split("\n");
  const segments: string[] = [];
  let first = 0;
  for (const { start, end } of protectedRanges(lines)) {
    if (start > first) segments.push(mapper(lines.slice(first, start).join("\n")));
    segments.push(lines.slice(start, end + 1).join("\n"));
    first = end + 1;
  }
  if (first < lines.length) segments.push(mapper(lines.slice(first).join("\n")));
  return segments.join("\n");
}

function normalizeListIndent(line: string): string {
  const match = /^(\s+)([-*+]|\d+\.)\s+/.exec(line);
  if (!match) return line;
  const spaces = match[1].length;
  if (spaces % 2 === 0) return line;
  return `${" ".repeat(spaces - 1)}${line.slice(spaces)}`;
}

function stripOrphanBoldDelimiters(content: string): string {
  return content.replace(
    /(^|\n)[ \t]*\*\*[ \t]*\n+([^\n*][^\n]*?)\n+[ \t]*\*\*[ \t]*(?=\n|$)/g,
    (_match, prefix: string, title: string) => `${prefix}**${title.trim()}**`
  );
}

const CHINESE_DIGITS: Record<string, number> = {
  "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
  "六": 6, "七": 7, "八": 8, "九": 9, "十": 10
};

function chineseToArabic(chinese: string): string {
  if (chinese === "十") return "10";
  if (chinese.startsWith("十")) return String(10 + (CHINESE_DIGITS[chinese[1]] ?? 0));
  if (chinese.endsWith("十")) return String((CHINESE_DIGITS[chinese[0]] ?? 0) * 10);
  if (chinese.includes("十")) {
    const [tens, ones] = chinese.split("十");
    return String((CHINESE_DIGITS[tens] ?? 0) * 10 + (CHINESE_DIGITS[ones] ?? 0));
  }
  return String(CHINESE_DIGITS[chinese] ?? chinese);
}
