import { Notice, TFile } from "obsidian";
import type { App } from "obsidian";
import type KnowFlowPlugin from "../../main";
import type { ChatMessage, ChatThread, ChatUsage, ViewContext } from "../../types";
import { selectRecentHistory, type ChatRequestMessage } from "../../services/chat/chat-context";
import { prepareArticleForAi } from "../../services/clipping/managed-content";
import { freshnessSelectionMatches, parseArticleUpdateReply, parseFreshnessRequest, renderFreshnessApplied, renderFreshnessCommit, renderFreshnessReview } from "../../services/chat/freshness-chat";
import { parseCodeFormatApply } from "../../services/chat/code-format-chat";
import { articleEditPreviewRequest, articleEditTargets, chatEdits, groupArticleEditPreview, isArticleEditQuestion, isArticleEditRequest, isEditOfferAccepted, renderArticleEditResult, renderArticleEditReview } from "../../services/chat/article-edit-chat";
import { commitNoteEdits, prepareTargetEdits, type EditItem, type NoteEditTarget } from "../../services/core/note-edits";
import type { FreshnessReview } from "../../services/learning/article-freshness";
import { resolveDeepSeekSearchKey } from "../../services/search/public-evidence";
import { detectHighlightRequest, stripHighlights, type HighlightAction } from "../../services/chat/mechanical-edits";
import { t } from "../../i18n";

interface PendingFreshnessReview {
  file: TFile;
  review: FreshnessReview;
  messageId: string;
  awaitingValidNumber?: true;
}

interface PendingArticleEdit {
  file: TFile;
  items: EditItem[];
  messageId: string;
}

interface EditRequest {
  file: TFile;
  instruction: string;
  conversation: ChatRequestMessage[];
  selection?: NoteEditTarget;
  preview: boolean;
}

interface PendingHighlight {
  file: TFile;
  snapshot: string;
  messageId: string;
  /** The preview already computed this; reuse it instead of scanning the note again on confirm. */
  result: { content: string; removed: number };
}

export class ChatController {
  activeThread: ChatThread | null = null;
  private failedEdits = new WeakMap<ChatThread, { messageId: string; request: EditRequest }>();
  private pendingFreshness = new WeakMap<ChatThread, PendingFreshnessReview>();
  private pendingArticleEdit = new WeakMap<ChatThread, PendingArticleEdit>();
  /** An answer that ends by asking whether to put it into the article. */
  private pendingEditOffer = new WeakMap<ChatThread, string>();
  /** A staged highlight strip waiting for "更新" / "不用". */
  private pendingHighlight = new WeakMap<ChatThread, PendingHighlight>();

  constructor(
    private app: App,
    private plugin: KnowFlowPlugin,
    private onStateChange: () => void
  ) {}

  getUsage(): ChatUsage {
    return this.activeThread?.usage ?? emptyChatUsage();
  }

  isSending(): boolean {
    return this.activeThread?.messages.some((message) =>
      message.role === "assistant" && (message.status === "pending" || message.status === "streaming")
    ) ?? false;
  }

  async submit(
    question: string,
    context: ViewContext,
    file: TFile | null,
    handlers: {
      onStart: () => void;
      onContent: (message: ChatMessage) => void;
      onReasoning: (message: ChatMessage) => void;
      useVaultSearch?: boolean;
      contextPaths?: string[];
      replay?: boolean;
      selection?: NoteEditTarget;
    }
  ): Promise<void> {
    if (!question) {
      new Notice(t("enterQuestion"));
      return;
    }
    if (this.isSending()) return;
    const now = new Date().toISOString();
    const thread = this.activeThread ?? createChatThread(context, file, now);
    const failed = this.failedEdits.get(thread);
    this.failedEdits.delete(thread);
    const retry = !handlers.replay && /^(?:重试修改|再试一次|重试|retry(?: edit)?|try again)[。！.!]*$/i.test(question.trim());
    const userMessage = createChatMessage("user", question, now, "done");
    const assistantMessage = createChatMessage("assistant", "", now, "pending");
    thread.messages.push(userMessage, assistantMessage);
    thread.updatedAt = now;
    this.activeThread = thread;
    handlers.onStart();
    this.onStateChange();

    let requestUsage = emptyChatUsage();
    try {
      const refreshMessage = () => {
        if (this.activeThread === thread) handlers.onContent(assistantMessage);
      };
      const onReasoning = (delta: string) => {
        appendReasoning(assistantMessage, delta);
        if (this.activeThread === thread) handlers.onReasoning(assistantMessage);
      };
      let result: string | null = null;
      if (retry && (failed || question.trim() === "重试修改")) {
        assistantMessage.kind = "article-edit";
        if (!failed || failed.messageId !== thread.messages.at(-3)?.id || failed.request.file !== file || !this.canEdit(thread, file)) {
          result = t("articleEditExpired");
        } else {
          result = await this.generateArticleEdit(thread, assistantMessage, failed.request, refreshMessage, onReasoning);
        }
      } else if (!handlers.replay) {
        result = (await this.handleFreshness(question, thread, file, assistantMessage, refreshMessage, onReasoning))
          ?? await this.handleArticleEdit(question, thread, file, assistantMessage, refreshMessage, onReasoning, handlers.selection);
      }
      if (result !== null) {
        assistantMessage.content = result;
      } else {
        requestUsage = await this.answerQuestion(question, file, thread, assistantMessage, handlers);
        if (this.pendingEditOffer.get(thread) === assistantMessage.id) {
          if (assistantMessage.content.trim()) assistantMessage.content = `${assistantMessage.content.trimEnd()}\n\n${t("articleEditOffer")}`;
          else this.pendingEditOffer.delete(thread);
        }
      }
      assistantMessage.status = "done";
      assistantMessage.completedAt = new Date().toISOString();
      thread.usage = addChatUsage(thread.usage, requestUsage);
    } catch (error) {
      if (this.pendingEditOffer.get(thread) === assistantMessage.id) this.pendingEditOffer.delete(thread);
      const message = error instanceof Error ? error.message : String(error);
      if (assistantMessage.kind) assistantMessage.content = "";
      assistantMessage.status = "error";
      assistantMessage.error = message;
      assistantMessage.completedAt = new Date().toISOString();
      new Notice(t("chatFailed", { message }), 8000);
    }
    if (file && !assistantMessage.kind) {
      thread.filePath = file.path;
      thread.contextLabel = file.basename;
    }
    thread.updatedAt = assistantMessage.completedAt ?? new Date().toISOString();
    this.onStateChange();
  }

  private async answerQuestion(
    question: string,
    file: TFile | null,
    thread: ChatThread,
    assistantMessage: ChatMessage,
    handlers: {
      onContent: (message: ChatMessage) => void;
      onReasoning: (message: ChatMessage) => void;
      useVaultSearch?: boolean;
      contextPaths?: string[];
    }
  ): Promise<ChatUsage> {
    const content = file ? await this.app.vault.read(file) : "";
    let retrievedContext = "";
    if (handlers.useVaultSearch) {
      try {
        retrievedContext = await this.plugin.semanticIndex.searchContext(question, file?.path);
      } catch (error) {
        new Notice(t("vaultSearchUnavailable", { message: error instanceof Error ? error.message : String(error) }), 6000);
      }
    }
    const attachedContext = await this.loadAttachedContext(handlers.contextPaths ?? []);
    retrievedContext = [attachedContext, retrievedContext].filter(Boolean).join("\n\n");
    const searchKey = this.plugin.settings?.deepseekSearchEnabled === true
      ? resolveDeepSeekSearchKey(this.plugin.settings, this.app.secretStorage)
      : "";
    const externalContext = searchKey && this.plugin.ai.externalContextForChat
      ? await this.plugin.ai.externalContextForChat(question, content, searchKey, () => {
        assistantMessage.content = t("searching");
        if (this.activeThread === thread) handlers.onContent(assistantMessage);
      })
      : "";
    assistantMessage.content = "";
    assistantMessage.status = "streaming";
    return this.plugin.ai.answerStream(
      thread.contextLabel,
      content,
      thread.messages.filter((message) => message.id !== assistantMessage.id),
      {
        onContent: (delta) => {
          assistantMessage.content += delta;
          assistantMessage.status = "streaming";
          if (this.activeThread === thread) handlers.onContent(assistantMessage);
        },
        onReasoning: (delta) => {
          appendReasoning(assistantMessage, delta);
          if (this.activeThread === thread) handlers.onReasoning(assistantMessage);
        },
        onUsage: () => {},
        retrievedContext,
        externalContext,
        suggestArticleEdit: this.pendingEditOffer.get(thread) === assistantMessage.id
      }
    );
  }

  /** Empty when DeepSeek Search is off. A missing key is an error only when the user turned search on. */
  private freshnessSearchKey(): string {
    if (this.plugin.settings?.deepseekSearchEnabled !== true) return "";
    const key = resolveDeepSeekSearchKey(this.plugin.settings, this.app.secretStorage);
    if (!key.trim()) throw new Error(t("deepseekSearchRequired"));
    return key;
  }

  private async handleFreshness(
    question: string,
    thread: ChatThread,
    file: TFile | null,
    message: ChatMessage,
    refreshMessage: () => void,
    onReasoning: (delta: string) => void
  ): Promise<string | null> {
    const request = parseFreshnessRequest(question);
    const previous = this.pendingFreshness.get(thread);
    const pending = previous && file && previous.file === file && previous.review.path === file.path
      && thread.messages.at(-3)?.id === previous.messageId ? previous : undefined;
    if (previous && !pending) this.pendingFreshness.delete(thread);
    const reply = pending ? parseArticleUpdateReply(question) : null;
    // A numbered reply can target a different preview or directly edit a numbered passage.
    if (request?.kind === "apply" && !pending && (this.articleEditReviewIsCurrent(thread, file)
      || isArticleEditRequest(question))) return null;
    if ((!request && !reply) || request?.kind === "classify") {
      if (pending) this.pendingFreshness.delete(thread);
      if (!request || !file || isArticleEditRequest(question) || !await this.plugin.ai.isFreshnessRequest(question)) return null;
    }
    message.kind = "article-freshness";
    if (!file || file.extension !== "md" || file.path !== thread.filePath
      || this.app.vault.getAbstractFileByPath(file.path) !== file) {
      return t("openArticleFirst");
    }
    const progress = (stage: string, detail?: string) => {
      message.content = detail ? `${stage} ${detail}` : stage;
      refreshMessage();
    };
    if (reply === "decline") {
      this.pendingFreshness.delete(thread);
      return t("freshnessUnchanged");
    }
    if (reply === "accept" && pending) {
      if (pending.awaitingValidNumber) {
        this.pendingFreshness.set(thread, { ...pending, messageId: message.id });
        return t("freshnessTryNumber");
      }
      return this.applyFreshnessUpdates(file, thread, pending.review, new Set(pending.review.updates.keys()), message, progress);
    }
    if (!request) return null;

    if (request.kind === "apply") {
      if (!pending) return t("freshnessNoPending");
      const { review } = pending;
      const indexes = request.numbers === "all"
        ? review.updates.map((_, index) => index)
        : [...new Set(request.numbers)].map((number) => number - 1);
      if (indexes.some((index) => index < 0 || index >= review.updates.length)) {
        this.pendingFreshness.set(thread, { ...pending, awaitingValidNumber: true, messageId: message.id });
        return t("freshnessBadIndex", { count: review.updates.length });
      }
      const chosen = review.updates[indexes[0]];
      if (request.label && (indexes.length !== 1 || !chosen || !freshnessSelectionMatches(chosen.action, chosen.status, request.label))) {
        this.pendingFreshness.set(thread, { ...pending, awaitingValidNumber: true, messageId: message.id });
        return t("freshnessPickMismatch", { n: indexes[0] + 1, label: request.label });
      }
      return this.applyFreshnessUpdates(file, thread, review, new Set(indexes), message, progress);
    }

    this.pendingFreshness.delete(thread);
    progress(t("readingArticle"));
    const review = await this.plugin.freshness.check(
      file,
      this.plugin.settings.chatModel,
      this.freshnessSearchKey(),
      progress,
      onReasoning
    );
    if (!review.updates.length || !thread.messages.includes(message)) return renderFreshnessReview(file.basename, review);
    this.pendingFreshness.set(thread, { file, review, messageId: message.id });
    return renderFreshnessReview(file.basename, review);
  }

  /**
   * Buttons for a review that is waiting for a reply. The button text is sent
   * as the reply, so it goes through the same parser as typed text.
   * Only the last message can offer buttons; anything said after it closes them.
   */
  replyChoices(thread: ChatThread, message: ChatMessage): Array<{ label: string; reply: string }> {
    if (thread.messages.at(-1) !== message) return [];
    if (this.failedEdits.get(thread)?.messageId === message.id && (message.status === "done" || message.status === "error")) {
      return [{ label: t("articleEditRetry"), reply: "重试修改" }];
    }
    if (message.status !== "done") return [];
    const freshness = this.pendingFreshness.get(thread);
    if ((freshness?.messageId === message.id && !freshness.awaitingValidNumber)
      || this.pendingArticleEdit.get(thread)?.messageId === message.id
      || this.pendingHighlight.get(thread)?.messageId === message.id
      || (this.pendingEditOffer.get(thread) === message.id && message.content.trim())) {
      return [
        { label: t("freshnessUpdateChoice"), reply: "更新" },
        { label: t("freshnessKeepChoice"), reply: "不用" }
      ];
    }
    return [];
  }

  private async applyFreshnessUpdates(
    file: TFile,
    thread: ChatThread,
    review: FreshnessReview,
    selected: Set<number>,
    message: ChatMessage,
    progress: (stage: string) => void
  ): Promise<string> {
    progress(t("updatingArticle"));
    const result = await this.plugin.freshness.apply(file, review, selected);
    const unselected = review.updates.filter((_, index) => !selected.has(index));
    if (!result || !Array.isArray(result.skipped)) {
      this.pendingFreshness.delete(thread);
      return renderFreshnessApplied(selected.size, unselected.length);
    }
    const summary = renderFreshnessCommit(result.written, result.skipped, unselected.length);
    if (!unselected.length) {
      this.pendingFreshness.delete(thread);
      return summary;
    }
    const next = { ...review, updates: unselected };
    this.pendingFreshness.set(thread, { file, review: next, messageId: message.id });
    return [summary, renderFreshnessReview(file.basename, next)].join("\n\n");
  }

  clearEditRetry(thread: ChatThread): void {
    this.failedEdits.delete(thread);
  }

  private canEdit(thread: ChatThread, file: TFile | null): boolean {
    return Boolean(file && file.extension === "md" && file.path === thread.filePath
      && this.app.vault.getAbstractFileByPath(file.path) === file);
  }

  /** A preview is waiting for the reply to come right after it. */
  private articleEditReviewIsCurrent(thread: ChatThread, file: TFile | null): boolean {
    const pending = this.pendingArticleEdit.get(thread);
    return Boolean(pending && file && pending.file === file && thread.messages.at(-3)?.id === pending.messageId);
  }

  /** Apply clear edit requests after validation, or stage an explicitly requested preview. */
  private async handleArticleEdit(
    question: string,
    thread: ChatThread,
    file: TFile | null,
    message: ChatMessage,
    refreshMessage: () => void,
    onReasoning: (delta: string) => void,
    selection?: NoteEditTarget
  ): Promise<string | null> {
    const pending = this.pendingArticleEdit.get(thread);
    const reviewIsCurrent = this.articleEditReviewIsCurrent(thread, file);
    const reply = reviewIsCurrent ? parseArticleUpdateReply(question) : null;
    const chosen = reviewIsCurrent ? parseCodeFormatApply(question) : null;
    const offered = this.pendingEditOffer.get(thread);
    const offerIsCurrent = Boolean(offered && thread.messages.at(-3)?.id === offered && this.canEdit(thread, file));
    this.pendingEditOffer.delete(thread);
    const previewRequest = articleEditPreviewRequest(question);
    let instruction = previewRequest ?? question;
    if (offerIsCurrent && parseArticleUpdateReply(question) === "decline") {
      message.kind = "article-edit";
      return t("freshnessUnchanged");
    }
    // Local mechanical edits (highlight stripping) never reach the model.
    const highlightPending = this.pendingHighlight.get(thread);
    const highlightReply = highlightPending && thread.messages.at(-3)?.id === highlightPending.messageId
      ? parseArticleUpdateReply(question) : null;
    if (highlightPending && !highlightReply) this.pendingHighlight.delete(thread);
    if (highlightReply && highlightPending) {
      if (highlightReply === "decline") {
        this.pendingHighlight.delete(thread);
        message.kind = "article-edit";
        return t("freshnessUnchanged");
      }
      return this.applyHighlightStrip(thread, highlightPending, file, message, refreshMessage);
    }
    const highlightRequest = detectHighlightRequest(instruction);
    if (highlightRequest) {
      return this.handleHighlightEdit(thread, file, message, refreshMessage, highlightRequest, previewRequest !== null);
    }
    // submit already appended the new question and its pending answer.
    const conversation = selectRecentHistory(thread.messages.slice(0, -2));
    let request = isArticleEditRequest(instruction);
    if (offerIsCurrent && isEditOfferAccepted(question)) {
      instruction = "按上一轮回答的具体建议补充文章。已有草稿就使用草稿。";
      request = true;
    }
    if (!request && !reply && !chosen) {
      if (pending) this.pendingArticleEdit.delete(thread);
      if (isArticleEditQuestion(question) || parseArticleUpdateReply(question)
        || /^(?:好|可以|行|嗯|ok|yes)[。！.!\s]*$/i.test(question.trim())) return null;
      const intent = this.canEdit(thread, file) && this.plugin.ai.classifyArticleEdit
        ? await this.plugin.ai.classifyArticleEdit(instruction, conversation)
        : "none";
      if (intent === "ask") this.pendingEditOffer.set(thread, message.id);
      if (intent !== "edit") return null;
      request = true;
    }

    message.kind = "article-edit";
    if (!file || file.extension !== "md" || file.path !== thread.filePath
      || this.app.vault.getAbstractFileByPath(file.path) !== file) {
      return t("editArticleFirst");
    }
    const progress = (stage: string) => {
      message.content = stage;
      refreshMessage();
    };
    if ((reply === "decline" || reply === "accept" || chosen) && pending) {
      if (reply === "decline") {
        this.pendingArticleEdit.delete(thread);
        return t("articleEditStopped");
      }
      if (reply === "accept") {
        return this.applyArticleEdit(thread, pending, new Set(pending.items.map((_, index) => index)), message, progress);
      }
      const numbers = chosen === "all" ? pending.items.map((_, index) => index) : (chosen ?? []).map((number) => number - 1);
      if (numbers.some((index) => index < 0 || index >= pending.items.length)) {
        return t("articleEditBadNumber", { count: pending.items.length });
      }
      return this.applyArticleEdit(thread, pending, new Set(numbers), message, progress);
    }
    if (!request) return t("articleEditNone");

    this.pendingArticleEdit.delete(thread);
    return this.generateArticleEdit(thread, message, {
      file, instruction, conversation, selection: offerIsCurrent ? undefined : selection, preview: previewRequest !== null
    }, refreshMessage, onReasoning);
  }

  private async generateArticleEdit(
    thread: ChatThread,
    message: ChatMessage,
    request: EditRequest,
    refreshMessage: () => void,
    onReasoning: (delta: string) => void
  ): Promise<string> {
    const { file, instruction, conversation, selection, preview } = request;
    const progress = (stage: string) => {
      message.content = stage;
      refreshMessage();
    };
    // Only a failed proposal can be replayed. Never repeat a write that may have committed.
    this.failedEdits.set(thread, { messageId: message.id, request });
    progress(t("readingArticle"));
    const content = await this.app.vault.read(file);
    const located = articleEditTargets(content, instruction, selection);
    if ("error" in located) {
      this.failedEdits.delete(thread);
      return located.error;
    }
    const proposal = await this.plugin.ai.proposeArticleEdits(
      instruction, content, onReasoning, conversation, located.targets, located.truncated
    );
    if (thread.messages.at(-1) !== message || this.failedEdits.get(thread)?.messageId !== message.id) {
      return t("articleEditExpired");
    }
    if (!proposal.edits) {
      if (proposal.failure === "articleEditClarify") this.failedEdits.delete(thread);
      if (proposal.failure) return t(proposal.failure);
      return t(proposal.byId && located.targets.every((target) => target.codeBlock) ? "codeEditInvalid" : "articleEditInvalid");
    }
    const prepared = proposal.byId
      ? prepareTargetEdits(content, located.targets, proposal.edits)
      : chatEdits(content, proposal.edits, located.targets);
    if (!prepared.items.length) {
      if (!prepared.rejected.length) return t(proposal.truncated ? "articleEditMissingLong" : "articleEditEmpty");
      if (proposal.truncated && prepared.rejected.some((item) => item.reason === "missing")) return t("articleEditMissingLong");
      const reason = prepared.rejected[0]?.reason;
      if (reason === "ambiguous") return t("articleEditAmbiguous");
      if (reason === "span") return t("articleEditSpan");
      if (reason === "protected") return t("articleEditReasonProtected");
      return t("articleEditMissing");
    }
    this.failedEdits.delete(thread);
    if (!preview) {
      const items = [...prepared.items];
      for (const rejected of prepared.rejected) items.splice(rejected.index, 0, { edits: [], skip: rejected.reason });
      return this.applyArticleEdit(thread, { file, items, messageId: message.id }, new Set(items.map((_, index) => index)), message, progress);
    }
    const items = groupArticleEditPreview(prepared.items);
    this.pendingArticleEdit.set(thread, { file, items, messageId: message.id });
    return renderArticleEditReview(items);
  }

  private async handleHighlightEdit(
    thread: ChatThread,
    file: TFile | null,
    message: ChatMessage,
    refreshMessage: () => void,
    action: HighlightAction,
    preview: boolean
  ): Promise<string> {
    message.kind = "article-edit";
    if (!file || file.extension !== "md" || file.path !== thread.filePath
      || this.app.vault.getAbstractFileByPath(file.path) !== file) {
      return t("editArticleFirst");
    }
    const progress = (stage: string) => { message.content = stage; refreshMessage(); };
    progress(t("readingArticle"));
    const content = await this.app.vault.read(file);
    const stripped = stripHighlights(content);
    if (action === "count") {
      return stripped.removed ? t("highlightCount", { count: stripped.removed }) : t("highlightNone");
    }
    if (!stripped.removed) return t("highlightNone");
    const pending = { file, snapshot: content, messageId: message.id, result: stripped };
    if (preview) {
      this.pendingHighlight.set(thread, pending);
      return t("highlightPreview", { count: stripped.removed });
    }
    return this.applyHighlightStrip(thread, pending, file, message, refreshMessage);
  }

  private async applyHighlightStrip(
    thread: ChatThread,
    pending: PendingHighlight,
    file: TFile | null,
    message: ChatMessage,
    refreshMessage: () => void
  ): Promise<string> {
    if (!file || file !== pending.file || !this.canEdit(thread, pending.file)) return t("editArticleFirst");
    const progress = (stage: string) => { message.content = stage; refreshMessage(); };
    progress(t("updatingArticle"));
    let changed = false;
    await this.app.vault.process(pending.file, (latest) => {
      if (latest !== pending.snapshot) { changed = true; return latest; }
      return pending.result.content;
    });
    this.pendingHighlight.delete(thread);
    if (changed) return t("highlightChanged");
    return pending.result.removed ? t("highlightRemoved", { count: pending.result.removed }) : t("highlightNone");
  }

  private async applyArticleEdit(
    thread: ChatThread,
    pending: PendingArticleEdit,
    selected: Set<number>,
    message: ChatMessage,
    progress: (stage: string) => void
  ): Promise<string> {
    if (!this.canEdit(thread, pending.file)) return t("editArticleFirst");
    progress(t("updatingArticle"));
    let commit = commitNoteEdits("", [], selected);
    let targetChanged = false;
    await this.app.vault.process(pending.file, (latest) => {
      if (!this.canEdit(thread, pending.file)) {
        targetChanged = true;
        return latest;
      }
      commit = commitNoteEdits(latest, pending.items, selected);
      return commit.content;
    });
    if (targetChanged) {
      this.pendingArticleEdit.delete(thread);
      return t("editArticleFirst");
    }
    const finished = new Set([...commit.written, ...commit.skipped.map((skip) => skip.index)]);
    const remaining = pending.items.filter((_, index) => !finished.has(index));
    if (remaining.length) this.pendingArticleEdit.set(thread, { file: pending.file, items: remaining, messageId: message.id });
    else this.pendingArticleEdit.delete(thread);
    const writtenCount = commit.written.reduce((count, index) => count + pending.items[index].edits.length, 0);
    return renderArticleEditResult(commit, remaining, writtenCount);
  }

  findPreviousUserMessage(thread: ChatThread, assistantId: string): ChatMessage | null {
    const index = thread.messages.findIndex((message) => message.id === assistantId);
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (thread.messages[cursor].role === "user") return thread.messages[cursor];
    }
    return null;
  }

  deleteTurn(thread: ChatThread, userMessageId: string): void {
    const index = thread.messages.findIndex((message) => message.id === userMessageId);
    if (index < 0) return;
    const count = thread.messages[index + 1]?.role === "assistant" ? 2 : 1;
    if (this.pendingFreshness.get(thread)?.messageId === thread.messages[index + 1]?.id) {
      this.pendingFreshness.delete(thread);
    }
    if (this.pendingArticleEdit.get(thread)?.messageId === thread.messages[index + 1]?.id) {
      this.pendingArticleEdit.delete(thread);
    }
    this.clearEditRetry(thread);
    thread.messages.splice(index, count);
    thread.updatedAt = new Date().toISOString();
    this.onStateChange();
  }

  async saveActiveThread(): Promise<void> {
    if (!this.activeThread || this.activeThread.messages.length === 0) {
      new Notice(t("nothingToSave"));
      return;
    }
    const path = await this.plugin.chatNotes.saveThread(this.activeThread);
    new Notice(t("chatSaved", { path }));
  }

  private async loadAttachedContext(paths: string[]): Promise<string> {
    const sections: string[] = [];
    let remaining = 10000;
    for (const path of paths) {
      if (remaining <= 0) break;
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      let markdown = "";
      try {
        markdown = await this.app.vault.cachedRead(file);
      } catch {
        continue;
      }
      const content = prepareArticleForAi(markdown).slice(0, remaining);
      if (!content) continue;
      sections.push(`[手动关联来源: ${file.path}]\n${content}`);
      remaining -= content.length;
    }
    return sections.join("\n\n");
  }
}

const REASONING_TAIL = 160;

/** The thinking line only shows its tail. Keeping the whole trace makes every token rewrite a huge string. */
function appendReasoning(message: ChatMessage, delta: string): void {
  if (!delta) return;
  if (delta.length >= REASONING_TAIL) {
    message.reasoning = delta.slice(-REASONING_TAIL);
    return;
  }
  const overflow = message.reasoning.length + delta.length - REASONING_TAIL;
  message.reasoning = overflow > 0 ? message.reasoning.slice(overflow) + delta : message.reasoning + delta;
}

function createChatThread(context: ViewContext, file: TFile | null, now: string): ChatThread {
  return {
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    sourceMode: context.mode,
    filePath: file?.path ?? null,
    contextLabel: file?.basename ?? "Current",
    messages: [],
    createdAt: now,
    updatedAt: now,
    usage: emptyChatUsage()
  };
}

function createChatMessage(
  role: ChatMessage["role"],
  content: string,
  now: string,
  status: ChatMessage["status"]
): ChatMessage {
  return {
    id: `message-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role,
    content,
    reasoning: "",
    createdAt: now,
    status
  };
}

function emptyChatUsage(): ChatUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
}

function addChatUsage(current: ChatUsage, next: ChatUsage): ChatUsage {
  return {
    promptTokens: current.promptTokens + next.promptTokens,
    completionTokens: current.completionTokens + next.completionTokens,
    totalTokens: current.totalTokens + next.totalTokens,
    estimated: current.estimated || next.estimated
  };
}
