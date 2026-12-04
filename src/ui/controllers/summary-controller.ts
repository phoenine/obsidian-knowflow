import { Notice, type App, type TFile } from "obsidian";
import type KnowFlowPlugin from "../../main";
import { parseSummaryCallout, type SummaryText } from "../../services/learning/summary-notes";
import { t } from "../../i18n";

interface CachedSummaryText {
  mtime: number;
  text: SummaryText | null;
}

export class SummaryController {
  private pending = new Set<string>();
  private errors = new Map<string, string>();
  private streamingTexts = new Map<string, string>();
  private streamingReasonings = new Map<string, string>();
  private textCache = new WeakMap<TFile, CachedSummaryText>();
  private textLoads = new WeakSet<TFile>();

  constructor(
    private app: App,
    private plugin: KnowFlowPlugin,
    private onStateChange: (filePath: string, reason: "generation" | "text") => void
  ) {}

  isPending(filePath: string): boolean {
    return this.pending.has(filePath);
  }

  getError(filePath: string): string | undefined {
    return this.errors.get(filePath);
  }

  getStreamingText(filePath: string): string | undefined {
    return this.streamingTexts.get(filePath);
  }

  getStreamingReasoning(filePath: string): string | undefined {
    return this.streamingReasonings.get(filePath);
  }

  getSummaryText(file: TFile): SummaryText | null | undefined {
    const cached = this.textCache.get(file);
    if (cached?.mtime !== file.stat.mtime) this.refreshText(file);
    return cached?.text;
  }

  cacheText(file: TFile, text: SummaryText | null): void {
    this.textCache.set(file, { mtime: file.stat.mtime, text });
  }

  async ensureSummary(
    file: TFile,
    force: boolean,
    handlers: {
      onDelta: (visible: string, reasoning: string) => void;
    }
  ): Promise<void> {
    const path = file.path;
    if (this.pending.has(path) || (!force && this.getCachedText(file))) return;
    this.pending.add(path);
    this.errors.delete(path);
    this.clearStreaming(path);
    this.onStateChange(path, "generation");
    try {
      const content = await this.app.vault.read(file);
      if (!force) {
        const existing = parseSummaryCallout(content);
        if (existing) {
          this.cacheText(file, existing);
          return;
        }
      }
      const summary = await this.plugin.ai.summarizeStream(
        path,
        file.basename,
        content,
        ({ content: preview, reasoning }) => {
          this.streamingTexts.set(path, preview);
          this.streamingReasonings.set(path, reasoning);
          handlers.onDelta(preview, reasoning);
        }
      );
      const saved = await this.plugin.summaryNotes.applySummary(
        file,
        { summary: summary.summary, reason: summary.reason, ...(summary.guide ? { guide: summary.guide } : {}) },
        undefined,
        path
      );
      this.cacheText(file, saved);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errors.set(path, message);
      new Notice(t("summaryFailedNotice", { message }), 8000);
    } finally {
      this.clearStreaming(path);
      this.pending.delete(path);
      this.onStateChange(path, "generation");
    }
  }

  private getCachedText(file: TFile): SummaryText | null | undefined {
    const cached = this.textCache.get(file);
    return cached?.mtime === file.stat.mtime ? cached.text : undefined;
  }

  private refreshText(file: TFile): void {
    const cached = this.textCache.get(file);
    const path = file.path;
    const mtime = file.stat.mtime;
    if (this.pending.has(path) || this.textLoads.has(file) || cached?.mtime === mtime) return;
    this.textLoads.add(file);
    void this.plugin.summaryNotes.loadSummaryText(file)
      .then((text) => {
        if (file.path !== path || file.stat.mtime !== mtime || this.pending.has(path)
          || this.textCache.get(file) !== cached) return;
        this.textCache.set(file, { mtime, text });
        const previousGuide = cached?.text?.guide ?? [];
        const guide = text?.guide ?? [];
        const guideChanged = previousGuide.length !== guide.length || guide.some((entry, index) => {
          const previous = previousGuide[index];
          return entry.heading !== previous.heading || entry.label !== previous.label || entry.detail !== previous.detail;
        });
        if (!cached || cached.text?.summary !== text?.summary || cached.text?.reason !== text?.reason || guideChanged) {
          this.onStateChange(path, "text");
        }
      })
      .catch((error) => console.error("KnowFlow: summary read failed", error))
      .finally(() => {
        this.textLoads.delete(file);
        if (file.path !== path || file.stat.mtime !== mtime) this.refreshText(file);
      });
  }

  private clearStreaming(filePath: string): void {
    this.streamingTexts.delete(filePath);
    this.streamingReasonings.delete(filePath);
  }
}
