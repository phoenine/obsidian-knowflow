import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const tempDir = await mkdtemp(join(tmpdir(), "knowflow-ui-controllers-"));
await esbuild.build({
  bundle: true,
  entryPoints: {
    "chat-controller": "src/ui/controllers/chat-controller.ts",
    "summary-controller": "src/ui/controllers/summary-controller.ts",
    "dom": "src/ui/dom.ts",
    "i18n": "src/i18n.ts",
    "sidebar-view": "src/ui/sidebar-view.ts",
    "task-overview-view": "src/ui/task-overview-view.ts",
    "chat-note-service": "src/services/chat/chat-note-service.ts"
  },
  format: "esm",
  outdir: tempDir,
  platform: "node",
  splitting: true,
  plugins: [{
    name: "stub-obsidian",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub-obsidian" }));
      build.onLoad({ filter: /.*/, namespace: "stub-obsidian" }, () => ({
        contents: [
          "export class Notice { constructor(message) { globalThis.knowflowNotices?.push(message); } }",
          "export class TFile {}",
          "export class TFolder {}",
          "export class ItemView { constructor(leaf) { this.app = leaf.app; } }",
          "export class MarkdownView { static [Symbol.hasInstance](view) { return view?.mockMarkdownView === true; } }",
          "export const MarkdownRenderer = {};",
          "export const normalizePath = (path) => path;",
          "export const parseYaml = () => ({});",
          "export const setIcon = () => {};",
          "export const setTooltip = (el, tooltip, options) => { el.setAttribute?.('aria-label', tooltip); globalThis.knowflowTooltips?.push({ el, tooltip, options }); };",
          "export const requestUrl = () => { throw new Error('Unexpected network request'); };"
        ].join("\n"),
        loader: "js"
      }));
    }
  }]
});

const { ChatController } = await import(pathToFileURL(join(tempDir, "chat-controller.js")).href);
const { SummaryController } = await import(pathToFileURL(join(tempDir, "summary-controller.js")).href);
const { bindButtonAction, disableButtonFeedback, enableButtonFeedback } = await import(pathToFileURL(join(tempDir, "dom.js")).href);
const { setAppLanguage } = await import(pathToFileURL(join(tempDir, "i18n.js")).href);
const { KnowFlowSidebarView } = await import(pathToFileURL(join(tempDir, "sidebar-view.js")).href);
const { renderTaskOverviewView } = await import(pathToFileURL(join(tempDir, "task-overview-view.js")).href);
const { ChatNoteService } = await import(pathToFileURL(join(tempDir, "chat-note-service.js")).href);

{
  const file = { path: "Articles/Harness.md" };
  const source = [
    "## 第一章",
    "同一段摘录。",
    "发布前必须完成审核。",
    "## 第二章",
    "### 目标小节",
    "同一段摘录。",
    "",
    "引用的第二段。",
    "发布前必须完成**审核**。"
  ].join("\n");
  const headings = [
    { heading: "第一章", level: 2, position: { start: { line: 0 } } },
    { heading: "第二章", level: 2, position: { start: { line: 3 } } },
    { heading: "目标小节", level: 3, position: { start: { line: 4 } } }
  ];
  let mode = "source";
  const actions = [];
  const leaf = {
    view: {
      mockMarkdownView: true,
      file,
      getMode: () => mode,
      getViewData: () => source,
      editor: {
        getValue: () => source,
        setCursor: (position) => actions.push(position),
        scrollIntoView: (range, center) => actions.push({ ...range, center })
      }
    },
    async openFile(target, options) {
      assert.equal(target, file);
      assert.deepEqual(options, { active: true });
    },
    setEphemeralState: (state) => actions.push(state)
  };
  const sidebar = Object.create(KnowFlowSidebarView.prototype);
  sidebar.app = {
    workspace: { getMostRecentLeaf: () => leaf },
    metadataCache: { getFileCache: () => ({ headings }) }
  };
  const open = (excerpt, section = "第二章") => sidebar.openKnowledgePointEvidence(file, { id: "point", evidence: { excerpt, section } });

  const position = { line: 5, ch: 0 };
  await open("同一段摘录。\n\n引用的第二段。");
  assert.deepEqual(actions.splice(0), [position, { from: position, to: position, center: true }]);
  await open("同一段摘录。");
  assert.deepEqual(actions.splice(0), [position, { from: position, to: position, center: true }]);
  const boldQuotePosition = { line: 8, ch: 0 };
  await open("发布前必须完成审核。");
  assert.deepEqual(actions.splice(0), [boldQuotePosition, { from: boldQuotePosition, to: boldQuotePosition, center: true }]);
  await open("发布前必须完成**审核**。", "第二章 > 目标小节");
  assert.deepEqual(actions.splice(0), [boldQuotePosition, { from: boldQuotePosition, to: boldQuotePosition, center: true }]);
  const relocatedQuotePosition = { line: 7, ch: 0 };
  await open("引用的第二段。", "第一章");
  assert.deepEqual(actions.splice(0), [relocatedQuotePosition, { from: relocatedQuotePosition, to: relocatedQuotePosition, center: true }]);

  mode = "preview";
  await open("同一段摘录。\n\n引用的第二段。");
  assert.deepEqual(actions.splice(0), [{ subpath: "#目标小节" }]);
  await open("发布前必须完成审核。");
  assert.deepEqual(actions.splice(0), [{ subpath: "#目标小节" }]);
  await open("已经改掉的原文摘录。");
  assert.deepEqual(actions.splice(0), [{ subpath: "#第二章" }]);
}

function chatElement(tag = "div", props = {}, elements = []) {
  const listeners = new Map();
  const element = {
    tag, props, style: {}, dataset: {}, ownerDocument: {}, disabled: false,
    createDiv: (options) => chatElement("div", options, elements),
    createSpan: (options) => chatElement("span", options, elements),
    createEl: (name, options) => chatElement(name, options, elements),
    querySelector: () => null, empty() {}, addClass() {}, setAttribute() {}, animate() {},
    setText(value) { this.textContent = value; }, closest: () => null,
    addEventListener(event, callback) {
      listeners.set(event, [...(listeners.get(event) ?? []), callback]);
    },
    emit(event) {
      if (!this.disabled) for (const callback of listeners.get(event) ?? []) callback();
    }
  };
  elements.push(element);
  return element;
}

{
  const captures = new Set();
  const classes = new Set();
  const handlers = new Map();
  const animations = [];
  let reducedMotion = false;
  let disabled = false;
  let activates = 0;
  const control = {
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: reducedMotion }) } },
    closest(selector) { return selector.includes(":disabled") && disabled ? this : null; },
    animate(frames, options) { animations.push({ frames, options }); },
    setAttribute(name, value) { assert.deepEqual([name, value], ["role", "button"]); },
    addEventListener(name, callback) { handlers.set(name, callback); },
    click() {
      dispatchFromIcon();
      handlers.get("click")();
    }
  };
  const root = {
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
    contains: (candidate) => candidate === control,
    addEventListener(type, callback, capture) {
      assert.deepEqual([type, capture], ["click", true]);
      captures.add(callback);
    },
    removeEventListener(type, callback, capture) {
      assert.deepEqual([type, capture], ["click", true]);
      captures.delete(callback);
    }
  };
  function dispatchFromIcon() {
    const event = { target: { closest: (selector) => selector.includes("button") ? control : null } };
    for (const capture of captures) capture.call(root, event);
  }

  enableButtonFeedback(root);
  enableButtonFeedback(root);
  assert.ok(classes.has("kf-press-scope"));
  dispatchFromIcon();
  assert.equal(animations.length, 1, "clicking an icon inside a dynamically added control has one animation");
  assert.equal(animations[0].frames[0].scale, "0.96");
  assert.ok(animations[0].options.duration > 0);

  disabled = true;
  dispatchFromIcon();
  assert.equal(animations.length, 1, "disabled controls provide no press feedback");
  disabled = false;
  reducedMotion = true;
  bindButtonAction(control, () => { activates += 1; });
  let prevented = false;
  handlers.get("keydown")({ key: " ", repeat: false, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, "Space activates the control without scrolling");
  assert.equal(activates, 1);
  assert.equal(animations.length, 2, "keyboard activation uses the same click feedback");
  assert.ok(animations[1].frames.every((frame) => !("scale" in frame)), "reduced motion keeps only a tone change");

  disableButtonFeedback(root);
  assert.equal(classes.size, 0);
  assert.equal(captures.size, 0);
}

{
  const file = { path: "Articles/Test.md", basename: "Test" };
  let renders = 0;
  const app = { vault: { read: async () => "文章正文" } };
  const plugin = {
    ai: {
      answerStream: async (_label, _content, _history, handlers) => {
        handlers.onContent("回答");
        handlers.onReasoning("思考");
        handlers.onUsage({ promptTokens: 10, completionTokens: 2, totalTokens: 12, estimated: false });
        return { promptTokens: 10, completionTokens: 2, totalTokens: 12, estimated: false };
      }
    },
    chatNotes: { saveThread: async () => "Chats/Test.md" }
  };
  const controller = new ChatController(app, plugin, () => { renders += 1; });
  let started = false;
  let streamed = "";
  await controller.submit("问题", { mode: "article-detail", activeFile: file, selectedPath: null }, file, {
    onStart: () => { started = true; },
    onContent: (message) => { streamed = message.content; },
    onReasoning: () => {}
  });

  assert.equal(started, true);
  assert.equal(streamed, "回答");
  assert.equal(controller.activeThread.messages.length, 2);
  assert.equal(controller.activeThread.messages[1].status, "done");
  assert.equal(controller.getUsage().totalTokens, 12);
  assert.equal(renders, 2, "chat should notify once when starting and once when finishing");

  controller.deleteTurn(controller.activeThread, controller.activeThread.messages[0].id);
  assert.equal(controller.activeThread.messages.length, 0);
}

{
  const file = { path: "Articles/Summary.md", basename: "Summary", stat: { mtime: 1 } };
  const stateChanges = [];
  let saved = null;
  let stored = null;
  const app = { vault: { read: async () => "文章正文" } };
  const plugin = {
    settings: {},
    ai: {
      summarizeStream: async (_path, _title, _content, onDelta) => {
        onDelta({ content: "核心观点\n- 内容", reasoning: "" });
        return {
          filePath: file.path,
          title: file.basename,
          briefDescription: "描述",
          summary: "核心观点\n- 内容",
          readingValue: 4,
          recommendedAction: "deep_learn",
          category: "知识积累",
          reason: "理由",
          tags: []
        };
      }
    },
    summaryNotes: {
      applySummary: async (_file, text, _meta, path) => {
        assert.equal(path, file.path);
        saved = text;
        return text;
      },
      loadSummaryText: async () => stored
    }
  };
  const controller = new SummaryController(app, plugin, (path) => stateChanges.push(path));
  let delta = "";
  await controller.ensureSummary(file, true, {
    onDelta: (visible) => { delta = visible; }
  });

  assert.equal(delta, "核心观点\n- 内容");
  assert.deepEqual(saved, { summary: "核心观点\n- 内容", reason: "理由" });
  assert.deepEqual(controller.getSummaryText(file), { summary: "核心观点\n- 内容", reason: "理由" });
  assert.equal(controller.isPending(file.path), false);
  assert.deepEqual(stateChanges, [file.path, file.path]);

  stored = { ...saved };
  file.stat.mtime += 1;
  assert.deepEqual(controller.getSummaryText(file), saved, "keep showing the existing summary during a body-only save");
  await new Promise(setImmediate);
  assert.deepEqual(stateChanges, [file.path, file.path], "reading back identical text must not notify the sidebar");

  stored = { ...saved, reason: "更新后的理由" };
  file.stat.mtime += 1;
  assert.deepEqual(controller.getSummaryText(file), saved, "keep the previous text until the read completes");
  await new Promise(setImmediate);
  assert.deepEqual(controller.getSummaryText(file), stored);
  assert.deepEqual(stateChanges, [file.path, file.path, file.path]);

  const previous = stored;
  const entry = { heading: "实现细节", label: "实现", detail: "跳到实现细节" };
  stored = { ...previous, guide: [entry] };
  file.stat.mtime += 1;
  assert.deepEqual(controller.getSummaryText(file), previous, "keep the previous summary until the guide loads");
  await new Promise(setImmediate);
  assert.deepEqual(controller.getSummaryText(file), stored);
  assert.deepEqual(stateChanges, [file.path, file.path, file.path, file.path], "a guide-only change refreshes the summary card");

  stored = { ...stored, guide: [{ ...entry }] };
  file.stat.mtime += 1;
  controller.getSummaryText(file);
  await new Promise(setImmediate);
  assert.equal(stateChanges.length, 4, "identical guide entries do not refresh the summary card");
}

{
  const previousWindow = globalThis.window;
  let nextTimer = 0;
  const timers = new Map();
  globalThis.window = {
    setTimeout(callback, ms) {
      assert.ok(ms >= 50 && ms <= 100);
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval: () => 1,
    requestAnimationFrame: () => 1
  };
  const paint = () => {
    assert.equal(timers.size, 1, "a burst of deltas schedules one paint");
    const [id, callback] = timers.entries().next().value;
    timers.delete(id);
    callback();
  };
  try {
    const file = { path: "Articles/Stream.md", basename: "Stream", stat: { mtime: 1 } };
    const context = { mode: "article-detail", activeFile: file, selectedPath: null };
    let active = file;
    let lookups = 0;
    let renders = 0;
    let emit, finish;
    const app = { workspace: { getActiveFile: () => active }, vault: { read: async () => "正文" } };
    const view = new KnowFlowSidebarView({ app }, {
      router: { getContext() { lookups += 1; return context; } },
      ai: { summarizeStream: (_path, _title, _content, onDelta) => new Promise((resolve) => {
        emit = onDelta;
        finish = resolve;
      }) },
      summaryNotes: { applySummary: async (_file, text) => text }
    });
    const root = chatElement();
    const elements = [];
    const card = chatElement("div", {}, elements);
    card.empty = () => { elements.length = 0; };
    card.querySelector = (selector) => elements.find((el) => el.props.cls === selector.slice(1)) ?? null;
    root.querySelector = (selector) => selector === ".kf-summary" ? card : null;
    view.containerEl = { children: [null, root] };
    view.renderedContextKey = "article-detail:" + file.path;
    view.renderArticleDetail = () => { renders += 1; };
    view.finishAutoComposer = () => {};
    const pending = view.ensureSummary(file, true);
    await new Promise(setImmediate);
    const initialLookups = lookups;
    for (let i = 1; i <= 100; i++) emit({ content: "", reasoning: "思考" + i });
    paint();
    assert.equal(card.querySelector(".kf-streaming-reasoning-latest").textContent, "思考100");
    for (let i = 1; i <= 100; i++) emit({ content: "正文" + i, reasoning: "" });
    paint();
    const preview = card.querySelector(".kf-streaming-text");
    assert.equal(preview.textContent, "正文100");
    assert.equal(card.querySelector(".kf-streaming-reasoning-latest"), null);
    emit({ content: "正文101", reasoning: "" });
    paint();
    assert.equal(preview.textContent, "正文101", "reuse the mounted preview");
    assert.equal(lookups, initialLookups, "deltas and paints never enumerate explorer items");
    assert.equal(renders, 1, "switching stream phases only updates the summary card");

    emit({ content: "上一页", reasoning: "" });
    active = { path: "Articles/Other.md" };
    paint();
    assert.equal(preview.textContent, "正文101", "do not paint into a different article");
    active = file;
    view.renderedContextKey = "chat:thread";
    emit({ content: "隐藏的预览", reasoning: "" });
    assert.equal(timers.size, 0, "an offscreen article does not schedule work");
    view.renderedContextKey = "article-detail:" + file.path;
    emit({ content: "写入前的预览", reasoning: "" });
    finish({ summary: "最终摘要", reason: "理由" });
    await pending;
    assert.equal(timers.size, 0, "completion cancels any stale paint");
    assert.equal(view.summaryController.getSummaryText(file).summary, "最终摘要");
    assert.equal(renders, 2);
  } finally {
    globalThis.window = previousWindow;
  }
}

{
  const file = { path: "Articles/Before.md", stat: { mtime: 1 } };
  const reads = [];
  const stateChanges = [];
  const current = { summary: "Current summary", reason: "" };
  let finishOldRead;
  const plugin = { summaryNotes: {
    loadSummaryText(target) {
      reads.push(target.path);
      if (reads.length > 1) return Promise.resolve(current);
      return new Promise((resolve) => { finishOldRead = resolve; });
    }
  } };
  const controller = new SummaryController({}, plugin, (...change) => stateChanges.push(change));
  assert.equal(controller.getSummaryText(file), undefined);
  file.path = "Articles/After.md";
  assert.equal(controller.getSummaryText(file), undefined);
  assert.deepEqual(reads, ["Articles/Before.md"], "there is only one pending read for the note");
  finishOldRead({ summary: "Old read", reason: "" });
  await new Promise(setImmediate);
  assert.deepEqual(reads, ["Articles/Before.md", "Articles/After.md"]);
  assert.deepEqual(stateChanges, [[file.path, "text"]], "the renamed note gets its own refresh");
  assert.deepEqual(controller.getSummaryText(file), current);
}

{
  const file = { path: "Articles/Article.md", basename: "Article", extension: "md" };
  const source = { title: "发布说明", url: "https://example.com/release" };
  const review = {
    path: file.path, original: "", checkedOn: "2026-11-23", verdict: "局部内容需要更新",
    coreConclusion: "核心结论仍有参考价值。", incomplete: [], held: [], unverified: [],
    updates: [
      { status: "已经失效", action: "修正", section: "一", before: "版本 1", after: "版本 2", reason: "版本已更新。", source: { ...source, date: "", quote: "已更新至版本 2" } },
      { status: "已经失效", action: "修正", section: "一", before: "上限 10", after: "上限 20", reason: "上限已提高。", source: { ...source, date: "", quote: "上限提升至 20" } }
    ]
  };
  const model = { runtime: "disabled", apiBaseUrl: "", apiKey: "", model: "" };
  const writes = [];
  const app = { vault: { getAbstractFileByPath: (path) => path === file.path ? file : null } };
  const plugin = {
    settings: {
      summaryModel: model, taskModel: model, chatModel: model,
      embeddingModel: model
    },
    freshness: {
      check: async (target, model) => {
        assert.equal(target, file);
        assert.equal(model, plugin.settings.chatModel);
        return review;
      },
      apply: async (target, snapshot, selected) => {
        assert.equal(target, file);
        assert.equal(snapshot.path, review.path);
        writes.push([...selected]);
        return { written: selected.size, skipped: [] };
      }
    }
  };
  const controller = new ChatController(app, plugin, () => {});
  const ask = async (question) => {
    await controller.submit(question, { mode: "article-detail", activeFile: file, selectedPath: null }, file, {
      onStart() {}, onContent() {}, onReasoning() {}
    });
    return controller.activeThread.messages.at(-1);
  };
  const checked = await ask("检查当前文章是否过时");
  assert.equal(checked.kind, "article-freshness");
  assert.match(checked.content, /\*\*2\*\* · \*\*修正\*\* · \*已经失效\*/);
  assert.match(checked.content, /\n\n---\n\n/);
  assert.match(checked.content, /\*\*原文\*\*\n> /);
  assert.match(checked.content, /要不要按这些建议更新原文/);
  assert.deepEqual(writes, []);
  assert.deepEqual(controller.replyChoices(controller.activeThread, checked).map((choice) => choice.reply), ["更新", "不用"], "freshness offers only update and decline");
  const view = new KnowFlowSidebarView({ app }, { ...plugin, router: { getContext: () => ({ mode: "article-detail", activeFile: file }) } });
  view.chatController = controller;
  const elements = [];
  view.renderChatChoices(chatElement("div", {}, elements), controller.activeThread, checked, file);
  assert.deepEqual(elements.filter(({ tag }) => tag === "button").map(({ props }) => props.text), ["更新", "不用"]);
  assert.equal(elements.some(({ tag }) => tag === "input"), false, "no checkboxes are rendered");

  const missing = await ask("只更新第十九项");
  assert.match(missing.content, /当前有 2 条更新/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, checked), [], "buttons hide once the user has replied");
  assert.deepEqual(controller.replyChoices(controller.activeThread, missing), []);
  assert.deepEqual(writes, []);
  assert.match((await ask("更新")).content, /请重新输入要更新的编号/);
  assert.deepEqual(writes, [], "an invalid number cannot authorize all updates");
  assert.match((await ask("apply: 1 · replace · outdated")).content, /不符/);
  assert.match((await ask("update")).content, /请重新输入要更新的编号/);
  assert.deepEqual(writes, [], "an unrecognized label cannot authorize all updates");
  assert.match((await ask("只更新第 100 项")).content, /当前有 2 条更新/);
  assert.match((await ask("only update item 100")).content, /当前有 2 条更新/);
  assert.deepEqual(writes, [], "an out-of-range reply preserves the review without writing");
  const picked = await ask("只更新第 2 项");
  assert.match(picked.content, /已更新 1 项/);
  assert.deepEqual(writes, [[1]], "an explicit item number writes it directly");
  await ask("检查并更新这篇文章");
  assert.deepEqual(writes, [[1]], "check-and-update waits for confirmation");
  await ask("更新第 1、2 条");
  assert.deepEqual(writes, [[1], [0, 1]]);
  controller.activeThread = null;
  assert.match((await ask("应用全部")).content, /本对话没有可应用/);
  assert.deepEqual(writes, [[1], [0, 1]], "a new thread cannot apply an earlier review");
  controller.activeThread = null;
  await ask("检查当前文章是否过时");
  const declined = await ask("不用");
  assert.match(declined.content, /原文保持不变/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, declined), []);

  assert.deepEqual(writes, [[1], [0, 1]]);
  const finalReview = await ask("检查当前文章是否过时");
  let confirmation;
  view.submitChat = (question) => { confirmation = ask(question); };
  const controls = [];
  view.renderChatChoices(chatElement("div", {}, controls), controller.activeThread, finalReview, file);
  controls.find(({ tag, props }) => tag === "button" && props.text === "更新").emit("click");
  const accepted = await confirmation;
  assert.match(accepted.content, /已更新 2 项，写在对应章节里/);
  assert.doesNotMatch(accepted.content, /原文/);
  assert.deepEqual(writes.at(-1), [0, 1]);
  controller.activeThread = null;
  app.vault.read = async () => "正文";
  await ask("检查当前文章是否过时");
  plugin.ai = { answerStream: async () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false }) };
  const casual = await ask("好");
  assert.notEqual(casual.kind, "article-freshness");
  assert.equal(writes.length, 3);
  const late = await ask("更新");
  assert.notEqual(late.kind, "article-freshness");
  assert.equal(writes.length, 3, "a later 更新 must not apply a review that ordinary chat already left behind");
  controller.activeThread = null;
  plugin.freshness.check = async () => ({
    ...review,
    updates: [],
    unverified: [{ section: "一", text: "版本 1", reason: "证据不足。" }]
  });
  const insufficient = await ask("检查当前文章是否过时");
  assert.match(insufficient.content, /证据不足，原文先不改/);
  assert.doesNotMatch(insufficient.content, /没有需要更新的内容/);
}

{
  const oldWindow = globalThis.window;
  globalThis.window = { requestAnimationFrame: () => 1, moment: () => ({ format: () => "20261127_100000" }) };
  try {
    const notes = new Map();
    const app = {
      metadataCache: { getFileCache: () => null },
      vault: {
        adapter: { exists: async (path) => notes.has(path) },
        createFolder: async () => {}, create: async (path, body) => notes.set(path, body),
        getAbstractFileByPath: () => null,
        getMarkdownFiles: () => [...notes.keys()].map((path) => ({ path })),
        cachedRead: async ({ path }) => notes.get(path)
      }
    };
    const chatNotes = new ChatNoteService(app, "Chat history");
    const context = { mode: "article-detail", activeFile: { path: "Articles/B.md" } };
    const view = new KnowFlowSidebarView({ app }, { chatNotes, router: { getContext: () => context } });
    const elements = [];
    const root = chatElement("div", {}, elements);
    let sidebarRebuilds = 0;
    root.empty = () => { sidebarRebuilds += 1; };
    view.containerEl = { children: [null, root] };
    view.renderArticleDetail = () => { view.renderedArticleMetadata = view.getArticleMetadataKey(undefined); };
    view.summaryController.getSummaryText = () => null;
    view.renderChatThread = () => {};
    view.finishAutoComposer = () => {};
    view.render();
    const time = "2026-11-27T00:00:00Z";
    view.chatController.activeThread = {
      id: "thread", filePath: context.activeFile.path, contextLabel: "B", sourceMode: "article-detail",
      createdAt: time, updatedAt: time, messages: [{ role: "user", content: "问题", createdAt: time }]
    };
    await view.chatController.saveActiveThread();
    context.activeFile = { path: "Articles/A.md" };
    view.render();
    assert.equal(view.chatController.activeThread, null);
    await view.openChatHistory();
    const saved = elements.find(({ props }) => props.cls === "kf-chat-history-item");
    saved.emit("click");
    assert.equal(view.chatController.activeThread.filePath, "Articles/B.md", "saved chats open from other articles");
    const rebuildsBeforeFocus = sidebarRebuilds;
    view.refreshWorkspaceContext();
    view.refreshAfterNoteChange(context.activeFile);
    assert.equal(sidebarRebuilds, rebuildsBeforeFocus, "focus changes and note saves must keep the active chat mounted");
    view.render();
    assert.equal(view.chatController.activeThread.filePath, "Articles/B.md", "ordinary rerenders keep the opened chat");
    context.activeFile = { path: "Articles/C.md" };
    view.refreshWorkspaceContext();
    assert.equal(view.chatController.activeThread, null, "navigating to another article still leaves the chat");
  } finally {
    globalThis.window = oldWindow;
  }
}

{
  const file = { path: "Articles/Related.md", extension: "md", stat: { mtime: 1 } };
  const context = { mode: "article-detail", activeFile: file, selectedPath: null };
  const app = { vault: { getAbstractFileByPath: () => null }, metadataCache: { getFileCache: () => null } };
  let related = [];
  const view = new KnowFlowSidebarView({ app }, {
    router: { getContext: () => context },
    settings: { articlesFolder: "Articles" },
    summaryNotes: { loadSummaryText: async () => null },
    semanticIndex: {
      getStats: () => ({ updatedAt: "index" }),
      isReady: () => true,
      isBuilding: () => false,
      findRelated: async () => related
    }
  });
  const root = chatElement();
  const card = chatElement();
  let cardUpdates = 0;
  card.empty = () => { cardUpdates += 1; };
  root.querySelector = (selector) => selector === ".kf-relevant-notes" ? card : null;
  view.containerEl = { children: [null, root] };
  view.renderedContextKey = `article-detail:${file.path}`;
  view.renderedArticleMetadata = view.getArticleMetadataKey(undefined);
  view.composerPreference = "closed";
  view.render = () => assert.fail("a note save must not rebuild the article sidebar");
  await view.loadRelatedNotes(file);
  assert.equal(cardUpdates, 1);

  file.stat.mtime += 1;
  view.refreshAfterNoteChange(file);
  await new Promise(setImmediate);
  assert.equal(cardUpdates, 1, "unchanged related notes stay mounted while indexing and after it finishes");

  related = [{ path: "Articles/New.md", title: "New" }];
  file.stat.mtime += 1;
  view.refreshAfterNoteChange(file);
  await new Promise(setImmediate);
  assert.equal(cardUpdates, 2, "changed related notes update only their own card");
}

{
  const file = { path: "Articles/Article.md", basename: "Article", extension: "md" };
  const source = { title: "发布说明", url: "https://example.com/release", date: "", quote: "已更新至版本 2" };
  const review = {
    path: file.path, original: "版本 1\n\n上限 10\n", checkedOn: "2026-11-23", verdict: "局部内容需要更新",
    coreConclusion: "", incomplete: [], held: [], unverified: [],
    updates: [
      { status: "已经失效", action: "修正", section: "一", before: "版本 1", after: "版本 2", reason: "版本已更新。", source },
      { status: "已经失效", action: "修正", section: "一", before: "上限 10", after: "上限 20", reason: "上限已提高。", source: { ...source, quote: "上限提升至 20" } }
    ]
  };
  const writes = [];
  let answered = false;
  const model = { runtime: "disabled", apiBaseUrl: "", apiKey: "", model: "" };
  const app = { vault: {
    getAbstractFileByPath: (path) => path === file.path ? file : null,
    read: async () => review.original
  } };
  const plugin = {
    settings: { summaryModel: model, taskModel: model, chatModel: model, embeddingModel: model },
    ai: {
      isFreshnessRequest: async () => false,
      answerStream: async () => {
        answered = true;
        return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
      }
    },
    freshness: {
      check: async () => review,
      apply: async (_target, _review, selected) => {
        writes.push([...selected]);
        return { written: selected.size, skipped: [] };
      }
    }
  };
  const controller = new ChatController(app, plugin, () => {});
  const ask = async (question, replay = false) => {
    await controller.submit(question, { mode: "article-detail", activeFile: file, selectedPath: null }, file, {
      onStart() {}, onContent() {}, onReasoning() {}, replay
    });
    return controller.activeThread.messages.at(-1);
  };
  await ask("检查当前文章是否过时");
  const first = await ask("应用第 1 个");
  assert.equal(answered, false);
  assert.deepEqual(writes, [[0]]);
  assert.match(first.content, /还有 1 项没写入/);
  assert.match(first.content, /上限 10/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, first).map((choice) => choice.reply), ["更新", "不用"]);
  const second = await ask("更新");
  assert.deepEqual(writes[1], [0]);
  assert.match(second.content, /已更新 1 项/);
  assert.doesNotMatch(second.content, /还有 1 项没写入/);
  assert.equal(answered, false);
  await ask("检查当前文章是否过时");
  const ordinary = await ask("最新的是哪一个？");
  assert.equal(answered, true);
  assert.deepEqual(controller.replyChoices(controller.activeThread, ordinary), []);
  const stale = await ask("应用第 1 个");
  assert.match(stale.content, /本对话没有可应用/);
  await ask("检查当前文章是否过时");
  await ask("换个角度解释", true);
  assert.match((await ask("应用第 1 个")).content, /本对话没有可应用/);
  assert.deepEqual(writes, [[0], [0]]);
}

{
  const file = { path: "Articles/Code.md", basename: "Code", extension: "md" };
  const fence = String.fromCharCode(96).repeat(3);
  const code = (text) => [fence + "python", text, fence].join("\n");
  const first = "def greet(name):\n    print(nam)";
  const second = "print( nam )";
  const fixture = () => ["# 示例", "## 介绍", code(first), "## 用法", code(second), ""].join("\n\n");
  let body = fixture();
  let proposal = [];
  let byId = false;
  const calls = [];
  const app = { vault: {
    getAbstractFileByPath: (path) => path === file.path ? file : null,
    read: async () => body,
    process: async (target, update) => { assert.equal(target, file); body = update(body); }
  } };
  const plugin = { settings: {}, ai: {
    classifyArticleEdit: async () => { assert.fail("explicit edits need no model classification"); },
    proposeArticleEdits: async (instruction, _article, _reasoning, _reply, targets) => {
      calls.push({ instruction, targets: targets.map(({ text }) => text) });
      return { edits: proposal, truncated: false, byId };
    }
  } };
  const controller = new ChatController(app, plugin, () => {});
  const ask = async (question, selection) => {
    await controller.submit(question, { mode: "article-detail", activeFile: file, selectedPath: null }, file, {
      onStart() {}, onContent() {}, onReasoning() {}, selection
    });
    return controller.activeThread.messages.at(-1);
  };

  const ambiguous = await ask("这段代码有 bug，帮我修复一下");
  assert.match(ambiguous.content, /找到多个代码块/);
  assert.equal(calls.length, 0);
  const selected = { start: body.indexOf(code(first)), text: code(first) };
  proposal = [{ op: "replace", anchor: first, text: "def greet(name):\n    # 使用参数\n    print(name)" }];
  const repaired = await ask("把这段代码整理一下，顺便修复错误并加注释", selected);
  assert.match(repaired.content, /已写入 1 处修改/);
  assert.deepEqual(calls[0].targets, [first], "the model sees the selected raw code without its fence");
  assert.ok(body.includes(code(proposal[0].text)));
  assert.ok(body.endsWith(code(second) + "\n\n"));

  body = ["## Setup", code("setup_one()"), code("setup_two()"), "## exp", code("exp_one()"), code("exp_two()")].join("\n\n");
  controller.activeThread = null;
  proposal = [{ before: "exp_two()", after: "# 说明\nexp_two()" }];
  assert.match((await ask("给 exp 里的第 2 个代码块加注释")).content, /已写入 1 处修改/);
  assert.deepEqual(calls.at(-1).targets, ["exp_two()"]);
  assert.ok(body.includes(code(proposal[0].after)));
  assert.ok(body.includes(code("setup_two()")));

  body = fixture();
  controller.activeThread = null;
  proposal = [{ before: second, after: "print(nam)" }];
  const preview = await ask("先预览，格式化第 2 个代码块里的内容");
  assert.deepEqual(calls.at(-1).targets, [second]);
  assert.deepEqual(controller.replyChoices(controller.activeThread, preview).map(({ reply }) => reply), ["更新", "不用"]);
  assert.equal(body, fixture());
  body = "旁边新增的一段。\n\n" + body;
  assert.match((await ask("应用全部")).content, /已写入 1 处修改/);
  assert.ok(body.startsWith("旁边新增的一段。"));
  assert.ok(body.includes(code(first)));
  assert.ok(body.includes(code("print(nam)")));

  body = fixture();
  controller.activeThread = null;
  const named = await ask("格式化第 2 节的代码块，先给我看看");
  assert.match(named.content, /要把这次修改写回文章吗/);
  assert.deepEqual(calls.at(-1).targets, [second]);
  body = body.replace(code(second), code(second + "\nprint(42)"));
  assert.doesNotMatch((await ask("更新")).content, /已写入/);
  assert.ok(body.includes(code(second + "\nprint(42)")));

  const groupedSource = "first = 1\nlast = 2";
  body = [code(groupedSource), code("other = 5")].join("\n\n");
  controller.activeThread = null;
  proposal = [
    { before: "first = 1", after: "first = 3" },
    { before: "last = 2", after: "last = 4" },
    { before: "other = 5", after: "other = 6" }
  ];
  const groupedPreview = await ask("先预览，格式化文章里的代码块");
  assert.match(groupedPreview.content, /\*\*1\*\* · 同一范围内的 2 处修改/);
  assert.match(groupedPreview.content, /first = 3/);
  assert.match(groupedPreview.content, /last = 4/);
  assert.match(groupedPreview.content, /\*\*2\*\* · 替换/);
  assert.match((await ask("应用第 1 项")).content, /已写入 2 处修改/);
  assert.ok(body.includes(code("first = 3\nlast = 4")));
  assert.ok(body.includes(code("other = 5")));
  assert.match((await ask("更新")).content, /已写入 1 处修改/);
  assert.ok(body.includes(code("other = 6")));

  body = fixture();
  controller.activeThread = null;
  proposal = [{ before: second, after: fence + "\n正文" }];
  const unsafe = await ask("修改第 2 个代码块");
  assert.match(unsafe.content, /破坏代码围栏/);
  assert.equal(body, fixture());

  byId = true;
  const cpp = (label, source) => [fence + label, source, fence].join("\r\n");
  const source = "int\u00a0x=1;";
  const raw = cpp("text", source);
  const changed = cpp("cpp", "int x = 1;");
  const duplicate = [raw, "中间的说明。", raw].join("\r\n");
  for (const instruction of ["格式化代码段", "格式化代码片段", "格式化代码块", "格式化所有代码块"]) {
    body = duplicate;
    controller.activeThread = null;
    proposal = [null, { language: "C++", content: "int x = 1;" }];
    assert.match((await ask(instruction)).content, /已写入 1 处修改/);
    assert.deepEqual(calls.at(-1).targets, [source, source]);
    assert.equal(body, [raw, "中间的说明。", changed].join("\r\n"));
  }
  controller.activeThread = null;
  body = raw;
  proposal = [{ language: "cpp", content: source }];
  assert.match((await ask("先预览，格式化代码段")).content, /text → cpp/);
  assert.equal(body, raw);
  body = cpp("java", source);
  assert.doesNotMatch((await ask("更新")).content, /已写入/);
  assert.equal(body, cpp("java", source));

  controller.activeThread = null;
  body = fixture();
  proposal = [{ language: "cpp", content: "print(name)" }];
  await ask("先预览，修复第二段代码");
  body = body.replace(second, "print(user)");
  assert.doesNotMatch((await ask("更新")).content, /已写入/);
  assert.equal(body, fixture().replace(second, "print(user)"));
  controller.activeThread = null;
  body = fixture();
  assert.match((await ask("修复第二段代码")).content, /已写入 1 处修改/);
  assert.equal(body, fixture().replace(second, "print(name)"), "keep an explicit language tag");

  controller.activeThread = null;
  body = raw;
  proposal = [{ language: "dataviewjs", content: "int x = 1;" }];
  assert.match((await ask("格式化代码块")).content, /已写入 1 处修改/);
  assert.equal(body, cpp("text", "int x = 1;"));
  proposal = [{ language: "cpp", content: "int x;\n" + fence + "\n正文" }];
  assert.match((await ask("格式化代码段")).content, /破坏代码围栏/);
  assert.equal(body, cpp("text", "int x = 1;"));
  proposal = null;
  assert.match((await ask("格式化代码段")).content, /编号或内容不完整/);
  assert.equal(body, cpp("text", "int x = 1;"));

  controller.activeThread = null;
  body = ["## 标题", "介绍。", raw, "原说明。"].join("\r\n");
  proposal = [{ content: "新标题" }, { op: "insert", at: "after", content: "第二段。" }, null, { content: "新说明。" }];
  const original = body;
  const mixedPreview = await ask("先预览，修改标题和说明，在介绍后补充一段");
  assert.match(mixedPreview.content, /新说明。/);
  assert.equal(body, original);
  assert.match((await ask("应用第 2 项")).content, /已写入 1 处修改/);
  assert.equal(body, original.replace("介绍。", "介绍。\r\n\r\n第二段。\r\n"));
  assert.match((await ask("更新")).content, /已写入 2 处修改/);
  assert.equal(body, ["## 新标题", "介绍。", "", "第二段。", "", raw, "新说明。"].join("\r\n"));
}

{
  const notices = [];
  globalThis.knowflowNotices = notices;
  const saved = [];
  let rejectWrite;
  const view = new KnowFlowSidebarView({ app: {} }, {
    quizNotes: {
      recordAnswer: async (_path, _index, key) => {
        saved.push(key);
        if (saved.length === 1) await new Promise((_, reject) => { rejectWrite = reject; });
      }
    }
  });
  const session = {
    filePath: "Articles/Queue.md",
    quizPath: "Archives/Queue_Quiz.md",
    questions: [{ answerKey: "B" }],
    index: 0,
    selectedKey: "B",
    submitted: false
  };
  const renders = [];
  view.quizSession = session;
  view.render = () => renders.push({ pending: view.submittingQuizSessions.has(session), submitted: session.submitted });
  const first = view.submitQuizAnswer(session);
  await view.submitQuizAnswer(session);
  assert.deepEqual(saved, ["B"], "a pending submission cannot write the same answer twice");
  rejectWrite(new Error("Vault is read-only"));
  await first;
  assert.equal(session.selectedKey, "B");
  assert.equal(session.submitted, false);
  assert.match(notices.at(-1), /答案保存失败：Vault is read-only/);
  await view.submitQuizAnswer(session);
  assert.deepEqual(saved, ["B", "B"]);
  assert.deepEqual(renders, [
    { pending: true, submitted: false },
    { pending: false, submitted: false },
    { pending: true, submitted: false },
    { pending: false, submitted: true }
  ]);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => { throw new Error("Clipboard access denied"); } }
  });
  try {
    await view.copyChatText("回答");
    assert.match(notices.at(-1), /复制失败：Clipboard access denied/);
  } finally {
    delete navigator.clipboard;
  }
  delete globalThis.knowflowNotices;
}

{
  const context = { mode: "task-overview", selectedPath: "Articles", activeFile: null };
  const retries = [];
  const rendered = [];
  const fakeElement = (options) => {
    if (options?.text) rendered.push(options.text);
    return {
      style: {},
      setAttribute() {},
      createDiv: fakeElement,
      createSpan: fakeElement,
      createEl: (_tag, props) => ({
        ...fakeElement(props),
        addEventListener: (_event, handler) => { if (props?.text === "重试") retries.push(handler); }
      })
    };
  };
  let taskCalls = 0;
  let reviewCalls = 0;
  let plan = null;
  let review = null;
  const view = new KnowFlowSidebarView({ app: {} }, {
    settings: { articlesFolder: "Articles", dailyNewArticleLimit: 4, dailyReviewQuestionCap: 10 },
    router: { getContext: () => context },
    store: {
      getDailyTaskPlan: () => plan,
      getDailyReviewSession: () => null,
      saveDailyTaskPlan: async (next) => {
        taskCalls += 1;
        if (taskCalls === 1) throw new Error("任务写入失败");
        plan = next;
      }
    },
    dailyReview: {
      getSession: () => review,
      ensureSession: async () => {
        reviewCalls += 1;
        if (reviewCalls === 1) throw new Error("题库读取失败");
        review = { questions: [], answers: {} };
      }
    }
  });
  view.getArticleFiles = () => [];
  view.getDailyTaskCandidates = () => [];
  view.summarizeArticles = () => ({
    stats: { scopePath: "Articles", total: 0, learned: 0, unread: 0 },
    categoryStats: [],
    weekly: { dailyLearned: [], dailyReview: [], reviewCount: 0, reviewAccuracy: null }
  });
  view.render = () => view.renderTaskOverview(fakeElement(), context);
  view.render();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([taskCalls, reviewCalls], [1, 1], "rendering load errors must not trigger another load");
  assert.ok(rendered.some((text) => text.includes("任务写入失败")));
  assert.ok(rendered.some((text) => text.includes("题库读取失败")));
  assert.ok(retries.length >= 2, "both errors should offer an explicit retry");
  for (const retry of retries.slice(-2)) retry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([taskCalls, reviewCalls], [2, 2]);
  assert.equal(view.dailyTaskPlanErrors.size + view.dailyReviewErrors.size, 0);
}

{
  // Explicit edits write immediately. Requested previews and suggestions require confirmation.
  const file = { path: "Articles/Edit.md", basename: "Edit", extension: "md" };
  let body = "开头保持不变。\n\n用队列连接生产者和消费者。\n\n结尾保持不变。\n";
  const app = {
    vault: {
      getAbstractFileByPath: (path) => path === file.path ? file : null,
      read: async () => body,
      process: async (target, update) => {
        assert.equal(target, file);
        body = update(body);
      }
    }
  };
  const plugin = {
    ai: {
      proposeArticleEdits: async (instruction, article) => {
        assert.match(instruction, /改成/);
        assert.match(article, /用队列连接生产者和消费者/);
        return { edits: [{ before: "用队列连接生产者和消费者。", after: "用队列解耦生产者和消费者。" }], truncated: false };
      },
      answerStream: async (_label, _content, _history, handlers) => {
        handlers.onContent("这是解释");
        return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
      }
    }
  };
  const controller = new ChatController(app, plugin, () => {});
  const ask = async (question) => {
    await controller.submit(question, { mode: "article-detail", activeFile: file, selectedPath: null }, file, {
      onStart() {}, onContent() {}, onReasoning() {}
    });
    return controller.activeThread.messages.at(-1);
  };

  const preview = await ask("先预览，把「用队列连接生产者和消费者。」改成更短的说法");
  assert.equal(preview.kind, "article-edit");
  assert.match(preview.content, /用队列连接生产者和消费者/);
  assert.match(preview.content, /要把这次修改写回文章吗/);
  assert.match(body, /用队列连接生产者和消费者/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, preview).map((choice) => choice.reply), ["更新", "不用"]);
  const written = await ask("更新");
  assert.match(written.content, /已写入 1 处修改/);
  assert.match(body, /用队列解耦生产者和消费者/);
  assert.doesNotMatch(body, /用队列连接生产者和消费者/);

  // Intent comes from the model, not from a list of phrasings.
  const answerWith = (text) => {
    plugin.ai.answerStream = async (_label, _content, _history, handlers) => {
      handlers.onContent(text);
      return { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false };
    };
  };
  const insertion = { op: "insert", anchor: "用队列解耦生产者和消费者。", at: "after", text: "在 AD 审计中的位置\n\n域控是 LDAP。" };
  plugin.ai.classifyArticleEdit = async (question) =>
    ({ "这篇内容有点少": "ask", "第二节好像少了背景": "ask" })[question] ?? "none";

  controller.activeThread = null;
  const sampleCode = "```c\nstruct vb2_queue { int type; };\n```";
  plugin.ai.proposeArticleEdits = async (instruction, _article, _onReasoning, conversation) => {
    assert.equal(instruction, "在文章中补充一些代码块示例");
    assert.deepEqual(conversation, [], "a fresh thread has no earlier answer to insert");
    return { edits: [{ ...insertion, text: sampleCode }], truncated: false };
  };
  const inserted = await ask("在文章中补充一些代码块示例");
  assert.match(inserted.content, /已写入 1 处修改/);
  assert.ok(body.includes(sampleCode));
  assert.deepEqual(controller.replyChoices(controller.activeThread, inserted), []);

  const flat = "struct vb2_queue { int type; };";
  body += `\n${flat}\n`;
  controller.activeThread = null;
  answerWith(sampleCode);
  const explainedCode = await ask("这个应该是代码块吧？");
  assert.deepEqual(controller.replyChoices(controller.activeThread, explainedCode), []);
  assert.ok(body.endsWith(`\n${flat}\n`));
  plugin.ai.proposeArticleEdits = async (instruction, _article, _onReasoning, conversation) => {
    assert.equal(instruction, "帮我更新代码块到文章中");
    assert.deepEqual(conversation, [{ role: "user", content: "这个应该是代码块吧？" }, { role: "assistant", content: sampleCode }]);
    return { edits: [{ op: "replace", anchor: flat, text: sampleCode }], truncated: false };
  };
  body = body.replace(`${sampleCode}\n\n`, "");
  const replaced = await ask("帮我更新代码块到文章中");
  assert.match(replaced.content, /已写入 1 处修改/);
  assert.ok(body.endsWith(`${sampleCode}\n`));

  controller.activeThread = null;
  answerWith("可以补一句为什么需要队列。");
  const offer = await ask("这篇内容有点少");
  assert.notEqual(offer.kind, "article-edit");
  assert.match(offer.content, /可以补一句为什么需要队列。\n\n要把这些内容写进文章吗？$/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, offer), [{ label: "更新", reply: "更新" }, { label: "不用", reply: "不用" }]);
  assert.doesNotMatch(body, /在 AD 审计中的位置/);
  plugin.ai.proposeArticleEdits = async (instruction, _article, _onReasoning, conversation) => {
    assert.match(instruction, /上一轮回答/);
    assert.deepEqual(conversation, [{ role: "user", content: "这篇内容有点少" }, { role: "assistant", content: "可以补一句为什么需要队列。" }], "the offer question is not article text");
    return { edits: [insertion], truncated: false };
  };
  const accepted = await ask("更新");
  assert.equal(accepted.kind, "article-edit");
  assert.match(accepted.content, /已写入 1 处修改/);
  assert.match(body, /在 AD 审计中的位置/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, accepted), []);

  controller.activeThread = null;
  answerWith("可以补一句为什么需要队列。");
  await ask("第二节好像少了背景");
  const declined = await ask("不用");
  assert.match(declined.content, /原文保持不变/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, declined), []);

  controller.activeThread = null;
  await ask("第二节好像少了背景");
  const beforeAcknowledgment = body;
  plugin.ai.classifyArticleEdit = async () => { throw new Error("isolated acknowledgments are read-only"); };
  assert.equal((await ask("好")).status, "done");
  assert.equal((await ask("更新")).status, "done", "a stale offer cannot be confirmed");
  assert.equal(body, beforeAcknowledgment);

  plugin.ai.classifyArticleEdit = async () => "none";
  answerWith("这是解释");

  controller.activeThread = null;
  const explained = await ask("为什么要用队列？");
  assert.equal(explained.content, "这是解释");
  assert.notEqual(explained.kind, "article-edit");
  assert.deepEqual(controller.replyChoices(controller.activeThread, explained), [], "ordinary answers do not ask to edit");
  plugin.ai.classifyArticleEdit = async () => { throw new Error("explicit commands and replies skip intent detection"); };

  body = "同样的句子。\n\n同样的句子。\n";
  controller.activeThread = null;
  plugin.ai.proposeArticleEdits = async () => ({ edits: [{ before: "同样的句子。", after: "不同的句子。" }], truncated: false });
  const ambiguous = await ask("把「同样的句子。」改成别的");
  assert.match(ambiguous.content, /不止一次/);
  assert.equal(body, "同样的句子。\n\n同样的句子。\n");

  body = "甲句。\n\n乙句。\n";
  controller.activeThread = null;
  plugin.ai.proposeArticleEdits = async () => ({
    edits: [
      { before: "甲句。", after: "甲句改。" },
      { before: "乙句。", after: "乙句改。" }
    ],
    truncated: false
  });
  const many = await ask("把甲句和乙句改短，先给我看看");
  assert.deepEqual(
    controller.replyChoices(controller.activeThread, many).map((choice) => choice.reply),
    ["更新", "不用"]
  );
  const one = await ask("应用第 1 个");
  assert.match(one.content, /已写入 1 处修改/);
  assert.match(body, /甲句改。/);
  assert.match(body, /乙句。/);
  assert.doesNotMatch(body, /乙句改/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, one).map((choice) => choice.reply), ["更新", "不用"]);
  const rest = await ask("更新");
  assert.match(rest.content, /已写入 1 处修改/);
  assert.match(body, /乙句改。/);
  assert.deepEqual(controller.replyChoices(controller.activeThread, rest), []);

  body = "1. 甲项。\n2. 乙项。\n";
  controller.activeThread = null;
  plugin.ai.proposeArticleEdits = async (instruction) => {
    assert.equal(instruction, "修改第 2 项");
    return { edits: [{ before: "乙项。", after: "乙项已修改。" }], truncated: false };
  };
  const numberedEdit = await ask("修改第 2 项");
  assert.equal(numberedEdit.kind, "article-edit");
  assert.match(numberedEdit.content, /已写入 1 处修改/);
  assert.equal(body, "1. 甲项。\n2. 乙项已修改。\n");

  controller.activeThread = null;
  const instruction = "把你的这个建议和想法更新到文章中";
  const conversation = [
    { role: "user", content: "这篇文章有价值吗？" },
    { role: "assistant", content: "第一点是检查格式，第二点是逐项验收。" },
    { role: "user", content: "第二点展开说说。" },
    { role: "assistant", content: "目标清单应附上验收标准。" }
  ];
  plugin.ai.classifyArticleEdit = async (question, history) => {
    if (question !== instruction) return "none";
    assert.deepEqual(history, conversation);
    return "edit";
  };
  answerWith(conversation[1].content);
  await ask(conversation[0].content);
  answerWith(conversation[3].content);
  await ask(conversation[2].content);
  let attempts = 0;
  const original = body;
  plugin.ai.proposeArticleEdits = async (command, article, _reasoning, history) => {
    assert.equal(command, instruction);
    assert.deepEqual(history, conversation);
    attempts += 1;
    if (attempts === 1) return { edits: null, failure: "articleEditBadJson" };
    assert.ok(article.includes("新加的段落。"), "retry reads the latest note");
    return { edits: [{ op: "insert", anchor: "新加的段落。", at: "after", text: conversation[3].content }] };
  };
  const failure = await ask(instruction);
  assert.match(failure.content, /解析.*JSON/);
  assert.equal(body, original);
  assert.deepEqual(controller.replyChoices(controller.activeThread, failure).map(({ reply }) => reply), ["重试修改"]);
  body += "\n新加的段落。\n";
  const retry = await ask("再试一次");
  assert.match(retry.content, /已写入 1 处修改/);
  assert.ok(body.includes(conversation[3].content));
  assert.deepEqual(controller.replyChoices(controller.activeThread, retry), []);
  const successBody = body;
  await ask("重试修改");
  assert.equal(attempts, 2, "a successful write cannot be replayed");
  assert.equal(body, successBody);

  attempts = 0;
  const failedPreview = await ask("先预览，" + instruction);
  assert.match(failedPreview.content, /解析.*JSON/);
  const retriedPreview = await ask("重试修改");
  assert.match(retriedPreview.content, /要把这次修改写回文章吗/);
  assert.equal(body, successBody, "a retry cannot upgrade preview permission to write");
  await ask("不用");

  attempts = 0;
  await ask(instruction);
  controller.deleteTurn(controller.activeThread, controller.activeThread.messages[0].id);
  assert.deepEqual(controller.replyChoices(controller.activeThread, controller.activeThread.messages.at(-1)), []);
  await ask("重试修改");
  assert.equal(attempts, 1);
  assert.equal(body, successBody);

}

{
  // Learning trend bar columns register a single Obsidian tooltip without a duplicate native title attribute.
  const createNode = (tag = "div", options = {}) => {
    const attrs = new Map(Object.entries(options?.attr ?? {}));
    const children = [];
    const node = {
      tag,
      cls: options?.cls ?? "",
      text: options?.text ?? "",
      style: {},
      children,
      attrs,
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      addClass(cls) { this.cls = this.cls ? `${this.cls} ${cls}` : cls; },
      addEventListener() {},
      querySelector() { return null; },
      createDiv(childOptions = {}) {
        const child = createNode("div", childOptions);
        children.push(child);
        return child;
      },
      createSpan(childOptions = {}) {
        const child = createNode("span", childOptions);
        children.push(child);
        return child;
      },
      createEl(childTag, childOptions = {}) {
        const child = createNode(childTag, childOptions);
        children.push(child);
        return child;
      }
    };
    return node;
  };
  const collectNodes = (node, list = []) => {
    list.push(node);
    for (const child of node.children) collectNodes(child, list);
    return list;
  };
  const noop = () => {};
  const renderWithLocale = (locale) => {
    setAppLanguage(locale);
    globalThis.knowflowTooltips = [];
    const root = createNode("div");
    renderTaskOverviewView(root, {
      stats: { scopePath: "Articles", total: 10, learned: 4, unread: 6 },
      categoryStats: [],
      tasks: [],
      review: null,
      loading: false,
      weeklyLearned: 10,
      weeklyReviewCount: 1,
      weeklyReviewAccuracy: 70,
      weeklyReadTrend: [4, 2, 1, 3, 0, 0, 0],
      weeklyReviewTrend: [10, 0, 0, 0, 0, 0, 0],
      onOpenTask: noop,
      onCompleteTask: noop,
      onRefreshTask: noop,
      onSkipTask: noop,
      onRetryTasks: noop,
      onRefreshReview: noop,
      onStartReview: noop
    });
    const tooltips = globalThis.knowflowTooltips.slice();
    delete globalThis.knowflowTooltips;
    return { root, tooltips };
  };

  try {
    const zhRender = renderWithLocale("zh");
    const columns = collectNodes(zhRender.root).filter((node) => node.cls.split(/\s+/).includes("kf-trend-column"));
    assert.equal(columns.length, 7, "all seven weekday columns should render");
    assert.equal(zhRender.tooltips.length, 7, "every weekday column should register an Obsidian tooltip");
    assert.deepEqual(
      zhRender.tooltips.map((entry) => entry.tooltip),
      [
        "阅读：4 篇\n复习：10 题",
        "阅读：2 篇\n复习：0 题",
        "阅读：1 篇\n复习：0 题",
        "阅读：3 篇\n复习：0 题",
        "阅读：0 篇\n复习：0 题",
        "阅读：0 篇\n复习：0 题",
        "阅读：0 篇\n复习：0 题"
      ]
    );
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index];
      const entry = zhRender.tooltips[index];
      assert.equal(entry.el, column);
      assert.deepEqual(entry.options, { placement: "top", delay: 120, classes: ["kf-trend-tooltip"] });
      assert.equal(column.getAttribute("aria-label"), entry.tooltip);
      for (const descendant of collectNodes(column)) {
        assert.equal(descendant.getAttribute("title"), null, "trend columns must not set title alongside Obsidian tooltips");
      }
    }

    const enRender = renderWithLocale("en");
    assert.equal(enRender.tooltips[0].tooltip, "Read: 4\nReview: 10");
    assert.equal(enRender.tooltips[4].tooltip, "Read: 0\nReview: 0");
  } finally {
    setAppLanguage("zh");
    delete globalThis.knowflowTooltips;
  }
}

await rm(tempDir, { recursive: true, force: true });
console.log("ui controller tests passed");
