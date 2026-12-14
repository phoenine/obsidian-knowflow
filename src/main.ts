import { normalizePath, Notice, Plugin, TFile, TFolder } from "obsidian";
import { AiService } from "./services/ai/ai-service";
import { ArticleLearningService } from "./services/learning/article-learning-service";
import { ChatNoteService } from "./services/chat/chat-note-service";
import { ClippingPipeline } from "./services/clipping/clipping-pipeline";
import { NoteOperationCoordinator } from "./services/core/note-operation-coordinator";
import { PathRouter } from "./services/core/path-router";
import { PluginDataManager } from "./services/core/plugin-data-manager";
import { loadModelCredentials, withoutPlaintextModelKeys } from "./services/core/model-credentials";
import { QuizNoteService } from "./services/learning/quiz-note-service";
import { KnowledgeStore } from "./services/core/store";
import { SummaryNoteService } from "./services/learning/summary-note-service";
import { DailyReviewService } from "./services/learning/daily-review-service";
import { SemanticIndexService } from "./services/search/semantic-index-service";
import { ArticleFreshness } from "./services/learning/article-freshness";
import { SkillStore } from "./services/core/skill-store";
import { SkillRunner } from "./services/core/skill-runner";
import { isMarkdownInFolder } from "./services/search/semantic-search";
import { DEFAULT_SETTINGS, KnowFlowSettingTab } from "./settings";
import { KNOWFLOW_VIEW_TYPE, type AiModelConfig, type KnowFlowSettings } from "./types";
import { KnowFlowSidebarView } from "./ui/sidebar-view";
import { disableButtonFeedback, enableButtonFeedback } from "./ui/dom";
import { setAppLanguage, t } from "./i18n";

export default class KnowFlowPlugin extends Plugin {
  settings: KnowFlowSettings;
  store: KnowledgeStore;
  router: PathRouter;
  ai: AiService;
  learningNotes: ArticleLearningService;
  chatNotes: ChatNoteService;
  pipeline: ClippingPipeline;
  quizNotes: QuizNoteService;
  summaryNotes: SummaryNoteService;
  dailyReview: DailyReviewService;
  semanticIndex: SemanticIndexService;
  freshness: ArticleFreshness;
  private noteOperations: NoteOperationCoordinator;
  private dataManager: PluginDataManager;
  private semanticRefreshTimers = new Map<string, number>();

  async onload(): Promise<void> {
    this.dataManager = new PluginDataManager(this);
    await this.loadSettings();

    this.store = new KnowledgeStore({
      loadData: async () => {
        const root = await this.dataManager.read();
        return root.store;
      },
      saveData: async (storeData: unknown) => {
        await this.dataManager.update((root) => ({ ...root, store: storeData }));
      }
    });
    await this.store.load();
    this.chatNotes = new ChatNoteService(this.app, this.settings.chatConversationFolder);
    this.router = new PathRouter(this.app, this.settings);
    this.noteOperations = new NoteOperationCoordinator();
    const skillRunner = new SkillRunner(new SkillStore(this.app.vault), this.app.vault);
    this.ai = new AiService(this.settings, skillRunner);
    this.freshness = new ArticleFreshness(this.app.vault, skillRunner, this.noteOperations);
    this.learningNotes = new ArticleLearningService(this.app, this.noteOperations);
    this.pipeline = new ClippingPipeline(this.app, this.settings, this.store, this.ai, this.noteOperations, skillRunner);
    this.quizNotes = new QuizNoteService(this.app, this.settings, this.noteOperations);
    this.dailyReview = new DailyReviewService(this.app, this.store, this.quizNotes, this.settings);
    this.summaryNotes = new SummaryNoteService(this.app, this.noteOperations);
    const pluginDir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
    this.semanticIndex = new SemanticIndexService(
      this.app,
      this.settings,
      normalizePath(`${pluginDir}/semantic-index.json`)
    );
    await this.semanticIndex.load();

    this.registerView(KNOWFLOW_VIEW_TYPE, (leaf) => new KnowFlowSidebarView(leaf, this));

    const ribbon = this.addRibbonIcon("brain", t("openKnowflow"), () => {
      void this.activateView().catch((error: unknown) => this.reportOpenViewError(error));
    });
    ribbon.classList.add("kf-pressable");
    enableButtonFeedback(ribbon);
    this.register(() => disableButtonFeedback(ribbon));

    this.addCommand({
      id: "open-sidebar",
      name: t("commandOpen"),
      callback: () => {
        void this.activateView().catch((error: unknown) => this.reportOpenViewError(error));
      }
    });

    this.addCommand({
      id: "process-current-clipping",
      name: t("commandProcess"),
      callback: async () => {
        const file = this.app.workspace.getActiveFile();
        if (!file) {
          new Notice(t("noActiveFile"));
          return;
        }
        await this.pipeline.process(file);
        this.refreshView();
      }
    });

    this.addCommand({
      id: "refresh-sidebar",
      name: t("commandRefresh"),
      callback: () => this.refreshView()
    });

    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf?.view instanceof KnowFlowSidebarView) return;
      this.forEachSidebar((view) => view.refreshWorkspaceContext());
    }));
    this.registerEvent(this.app.workspace.on("file-open", () => {
      this.forEachSidebar((view) => view.refreshWorkspaceContext());
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile) {
        void this.semanticIndex.migratePath(oldPath, file.path)
          .catch((error) => console.error("KnowFlow: semantic rename failed", error));
        void this.handleFileRename(oldPath, file.path);
        return;
      }
      if (file instanceof TFolder) {
        void this.semanticIndex.migrateFolder(oldPath, file.path)
          .catch((error) => console.error("KnowFlow: semantic folder rename failed", error));
        // Obsidian fires a single rename event for the folder itself; it does
        // not emit separate events for each descendant file, so any stored
        // learning/pipeline state keyed by those old file paths must
        // be migrated here or they become permanently orphaned.
        void this.handleFolderRename(oldPath, file.path);
        return;
      }
      this.refreshView();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (file instanceof TFile) {
        void this.semanticIndex.removePath(file.path)
          .catch((error) => console.error("KnowFlow: semantic delete failed", error));
        void this.store.forgetPath(file.path).then(() => this.refreshView());
        return;
      }
      if (file instanceof TFolder) {
        void this.semanticIndex.removeFolder(file.path)
          .catch((error) => console.error("KnowFlow: semantic folder delete failed", error));
        // Same "single event for the folder itself" caveat as rename above:
        // clean up every stored record under the deleted folder in one pass.
        void this.store.forgetFolder(file.path).then(() => this.refreshView());
        return;
      }
      this.refreshView();
    }));
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (file instanceof TFile) this.scheduleSemanticRefresh(file);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file instanceof TFile) this.scheduleSemanticRefresh(file);
    }));

    this.addSettingTab(new KnowFlowSettingTab(this.app, this));
  }

  private async handleFileRename(oldPath: string, newPath: string): Promise<void> {
    try {
      await this.quizNotes.updateSourcePath(newPath);
    } catch (error) {
      new Notice(t("quizLinkFailed", { message: error instanceof Error ? error.message : String(error) }));
    }
    await this.store.migratePath(oldPath, newPath);
    this.refreshView();
  }

  private async handleFolderRename(oldPath: string, newPath: string): Promise<void> {
    try {
      await this.quizNotes.updateSourceFolder(newPath);
    } catch (error) {
      new Notice(t("quizLinksFailed", { message: error instanceof Error ? error.message : String(error) }));
    }
    await this.store.migrateFolder(oldPath, newPath);
    this.refreshView();
  }

  onunload(): void {
    for (const timer of this.semanticRefreshTimers.values()) window.clearTimeout(timer);
    this.semanticRefreshTimers.clear();
  }

  private scheduleSemanticRefresh(file: TFile): void {
    if (!this.app.workspace.layoutReady) return;
    const indexed = this.isArticlePath(file) && (this.semanticIndex.isBuilding() || this.semanticIndex.hasCompatibleIndex());
    if (!indexed && !this.app.workspace.getLeavesOfType(KNOWFLOW_VIEW_TYPE).some(({ view }) =>
      view instanceof KnowFlowSidebarView && view.tracksRelatedNote(file)
    )) return;
    const previous = this.semanticRefreshTimers.get(file.path);
    if (previous !== undefined) window.clearTimeout(previous);
    const timer = window.setTimeout(() => {
      this.semanticRefreshTimers.delete(file.path);
      const refresh = () => this.forEachSidebar((view) => view.refreshAfterNoteChange(file));
      if (!this.isArticlePath(file) || (!this.semanticIndex.isBuilding() && !this.semanticIndex.hasCompatibleIndex())) {
        refresh();
        return;
      }
      void this.semanticIndex.refreshFile(file)
        .catch((error) => console.error("KnowFlow: semantic refresh failed", error))
        .then(refresh);
    }, 1500);
    this.semanticRefreshTimers.set(file.path, timer);
  }

  private isArticlePath(file: TFile): boolean {
    return isMarkdownInFolder(
      file,
      this.settings.articlesFolder,
      this.settings.semanticIndexExcludeFolders
    );
  }

  async loadSettings(): Promise<void> {
    const root = await this.dataManager.read();
    const savedSettings = "settings" in root ? (root as { settings?: Partial<KnowFlowSettings> }).settings : root;
    this.settings = normalizeSettings(savedSettings);
    loadModelCredentials(this.settings, this.app.secretStorage);
    if (withoutPlaintextModelKeys(root) !== root) await this.persistSettings();
    setAppLanguage(this.settings.language);
  }

  async saveSettings(): Promise<void> {
    setAppLanguage(this.settings.language);
    await this.persistSettings();
    this.router?.updateSettings(this.settings);
    this.ai?.updateSettings(this.settings);
    this.pipeline?.updateSettings(this.settings);
    this.quizNotes?.updateSettings(this.settings);
    this.dailyReview?.updateSettings(this.settings);
    this.semanticIndex?.updateSettings(this.settings);
    this.chatNotes?.updateFolder(this.settings.chatConversationFolder);
    this.refreshView();
  }

  private async persistSettings(): Promise<void> {
    await this.dataManager.update((root) => withoutPlaintextModelKeys({ ...root, settings: this.settings }));
  }

  private reportOpenViewError(error: unknown): void {
    new Notice(t("openKnowflowFailed", { message: error instanceof Error ? error.message : String(error) }));
  }

  async activateView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(KNOWFLOW_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      this.refreshView();
      return;
    }

    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) throw new Error(t("openKnowflowSidebarUnavailable"));
    await leaf.setViewState({ type: KNOWFLOW_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  refreshView(): void {
    this.forEachSidebar((view) => view.render());
  }

  private forEachSidebar(action: (view: KnowFlowSidebarView) => void): void {
    for (const leaf of this.app.workspace.getLeavesOfType(KNOWFLOW_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof KnowFlowSidebarView) {
        action(view);
      }
    }
  }
}

function normalizeSettings(savedSettings: unknown): KnowFlowSettings {
  const saved = savedSettings && typeof savedSettings === "object" ? savedSettings as Record<string, unknown> : {};
  const legacyRuntime = typeof saved.aiProvider === "string" ? saved.aiProvider : undefined;
  const legacyBaseUrl = typeof saved.apiBaseUrl === "string" ? saved.apiBaseUrl : undefined;
  const legacyApiKey = typeof saved.apiKey === "string" ? saved.apiKey : undefined;
  const summaryModel = normalizeModelConfig(saved.summaryModel, DEFAULT_SETTINGS.summaryModel, legacyRuntime, legacyBaseUrl, legacyApiKey);

  const settings: KnowFlowSettings = {
    ...DEFAULT_SETTINGS,
    ...saved,
    dailyReviewQuestionCap: normalizePositiveInt(
      saved.dailyReviewQuestionCap ?? saved.dailyReviewLimit,
      DEFAULT_SETTINGS.dailyReviewQuestionCap
    ),
    summaryModel,
    taskModel: normalizeModelConfig(
      saved.taskModel ?? saved.pipelineModel ?? saved.knowledgePointsModel ?? saved.knowledgeMapModel ?? saved.quizModel,
      DEFAULT_SETTINGS.taskModel,
      legacyRuntime,
      legacyBaseUrl,
      legacyApiKey
    ),
    chatModel: normalizeModelConfig(saved.chatModel, DEFAULT_SETTINGS.chatModel, legacyRuntime, legacyBaseUrl, legacyApiKey),
    embeddingModel: normalizeModelConfig(saved.embeddingModel, DEFAULT_SETTINGS.embeddingModel),
    semanticIndexExcludeFolders: normalizeFolderList(
      saved.semanticIndexExcludeFolders,
      DEFAULT_SETTINGS.semanticIndexExcludeFolders
    ),
    language: saved.language === "en" ? "en" : "zh",
    deepseekSearchEnabled: saved.deepseekSearchEnabled === true
  };
  delete (settings as typeof settings & { apiKey?: unknown }).apiKey;
  delete (settings as typeof settings & { knowledgeMapModel?: unknown }).knowledgeMapModel;
  delete (settings as typeof settings & { knowledgePointsModel?: unknown }).knowledgePointsModel;
  delete (settings as typeof settings & { pipelineModel?: unknown }).pipelineModel;
  delete (settings as typeof settings & { quizModel?: unknown }).quizModel;
  delete (settings as typeof settings & { autoOrganize?: unknown }).autoOrganize;
  delete (settings as typeof settings & { autoGenerateSummary?: unknown }).autoGenerateSummary;
  delete (settings as typeof settings & { autoGenerateQuiz?: unknown }).autoGenerateQuiz;
  delete (settings as typeof settings & { translateEnglishClippings?: unknown }).translateEnglishClippings;
  delete (settings as typeof settings & { autoCreateCategoryFolders?: unknown }).autoCreateCategoryFolders;
  delete (settings as typeof settings & { confirmBeforeWrite?: unknown }).confirmBeforeWrite;
  delete (settings as typeof settings & { defaultArticleCategory?: unknown }).defaultArticleCategory;
  delete (settings as typeof settings & { dailyReviewLimit?: unknown }).dailyReviewLimit;
  delete (settings as typeof settings & { autoLinkRelatedArticles?: unknown }).autoLinkRelatedArticles;
  delete (settings as typeof settings & { autoReviewRelatedArticles?: unknown }).autoReviewRelatedArticles;
  delete (settings as typeof settings & { autoAnalyzeRelatedArticles?: unknown }).autoAnalyzeRelatedArticles;
  delete (settings as typeof settings & { embeddingDimensions?: unknown }).embeddingDimensions;
  return settings;
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  if (typeof value === "string" && value.trim()) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return fallback;
}

function normalizeFolderList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return Array.from(new Set(value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)));
}

function normalizeModelConfig(
  value: unknown,
  fallback: AiModelConfig,
  legacyRuntime?: string,
  legacyBaseUrl?: string,
  legacyApiKey?: string
): AiModelConfig {
  const runtime = normalizeRuntime(legacyRuntime) ?? fallback.runtime;
  if (typeof value === "string") {
    return {
      runtime,
      apiBaseUrl: legacyBaseUrl ?? fallback.apiBaseUrl,
      apiKey: legacyApiKey ?? fallback.apiKey,
      model: value || fallback.model
    };
  }
  if (value && typeof value === "object") {
    const candidate = value as Partial<AiModelConfig>;
    return {
      runtime: normalizeRuntime(candidate.runtime) ?? runtime,
      apiBaseUrl: typeof candidate.apiBaseUrl === "string" ? candidate.apiBaseUrl : legacyBaseUrl ?? fallback.apiBaseUrl,
      apiKey: typeof candidate.apiKey === "string" ? candidate.apiKey : legacyApiKey ?? fallback.apiKey,
      model: typeof candidate.model === "string" && candidate.model.trim() ? candidate.model : fallback.model
    };
  }
  return {
    ...fallback,
    runtime,
    apiBaseUrl: legacyBaseUrl ?? fallback.apiBaseUrl,
    apiKey: legacyApiKey ?? fallback.apiKey
  };
}

function normalizeRuntime(value: unknown): AiModelConfig["runtime"] | null {
  if (value === "openai-compatible" || value === "ollama" || value === "lm-studio" || value === "disabled") {
    return value;
  }
  if (value === "openai" || value === "deepseek") {
    return "openai-compatible";
  }
  return null;
}
