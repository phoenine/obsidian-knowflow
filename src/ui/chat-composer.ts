import { setIcon } from "obsidian";
import { t } from "../i18n";
import { button, iconButton, iconSpan, row, setStyles } from "./dom";

interface ChatComposerProps {
  contextLabel: string;
  modelName: string;
  draft: string;
  focusDraft: boolean;
  focusSelection?: [number, number] | null;
  tokenCount: number;
  tokenEstimated: boolean;
  sending: boolean;
  vaultSearchEnabled: boolean;
  vaultSearchAvailable: boolean;
  additionalContextPaths: string[];
  onDraftChange: (value: string) => void;
  onSubmit: (question: string) => void;
  onSaveNote: () => void;
  onOpenHistory: () => void;
  onToggleVaultSearch: () => void;
  onRemoveContext: (path: string) => void;
  onCollapse: () => void;
}

function createComposer(root: HTMLElement, padding: string): HTMLElement {
  return setStyles(root.createDiv({ cls: "kf-composer" }), {
    backgroundColor: "var(--background-primary)",
    borderTop: "1px solid color-mix(in srgb, var(--interactive-accent) 18%, var(--background-modifier-border))",
    display: "flex",
    flexDirection: "column",
    flexShrink: "0",
    gap: "8px",
    padding
  });
}

export function renderCollapsedChatComposer(
  root: HTMLElement,
  status: string,
  restoreFocus: boolean,
  onExpand: () => void
): void {
  root.setCssStyles({ paddingBottom: "0" });
  const composer = createComposer(root, "6px 12px 4px");
  const toggle = setStyles(button(composer, "", onExpand), {
    gap: "7px",
    justifyContent: "flex-start",
    minWidth: "0",
    textAlign: "left"
  });
  toggle.addClass("kf-composer-expand");
  toggle.setAttribute("aria-expanded", "false");
  iconSpan(toggle, "message-square").setAttribute("aria-hidden", "true");
  toggle.createSpan({ text: t("chatWithArticle") });
  if (status) {
    setStyles(toggle.createSpan({ text: status }), {
      color: "var(--text-muted)",
      fontSize: "12px",
      fontWeight: "500"
    });
  }
  const chevron = iconSpan(toggle, "chevron-up");
  chevron.setAttribute("aria-hidden", "true");
  setStyles(chevron, { color: "var(--text-muted)", marginLeft: "auto" });
  if (restoreFocus) window.requestAnimationFrame(() => {
    if (toggle.isConnected) toggle.focus({ preventScroll: true });
  });
}

export function renderChatComposer(root: HTMLElement, props: ChatComposerProps): void {
  const composer = createComposer(root, "10px 12px");

  const toolbar = row(composer, "kf-composer-toolbar");
  setStyles(toolbar, {
    flexWrap: "wrap",
    gap: "4px 8px",
    justifyContent: "space-between",
    minHeight: "24px"
  });
  const mode = row(toolbar);
  setStyles(mode, { gap: "8px" });
  setStyles(mode.createDiv({ text: t("chatFree") }), {
    color: "var(--text-normal)",
    fontSize: "13px",
    fontWeight: "600"
  });
  setStyles(mode.createDiv({
    text: `${props.tokenEstimated ? "~" : ""}${formatTokenCount(props.tokenCount)}`,
    cls: "kf-chat-tokens"
  }), {
    color: "var(--text-muted)",
    fontSize: "12px",
    fontWeight: "600"
  });
  const tools = row(toolbar);
  setStyles(tools, { gap: "2px", marginLeft: "auto" });
  const tool = (label: string, icon: string, onClick: () => void): HTMLButtonElement => {
    const btn = iconButton(tools, label, icon, onClick);
    btn.addClass("kf-icon-button-ghost");
    return setStyles(btn, {
      height: "26px",
      width: "26px"
    });
  };
  const vaultSearch = iconButton(
    tools,
    props.vaultSearchEnabled ? t("vaultSearchOff") : t("vaultSearchOn"),
    "database",
    props.onToggleVaultSearch
  );
  setStyles(vaultSearch, {
    backgroundColor: props.vaultSearchEnabled
      ? "color-mix(in srgb, var(--interactive-accent) 12%, transparent)"
      : "transparent",
    border: "0",
    color: props.vaultSearchEnabled ? "var(--text-accent)" : "var(--text-muted)",
    height: "26px",
    opacity: props.vaultSearchAvailable ? "1" : "0.45",
    width: "26px"
  });
  tool(t("saveToNote"), "download", props.onSaveNote);
  tool(t("chatHistory"), "history", props.onOpenHistory).addClass("kf-chat-history-button");
  tool(t("collapseChat"), "chevron-down", props.onCollapse).setAttribute("aria-expanded", "true");

  const panel = composer.createDiv({ cls: "kf-composer-panel" });
  setStyles(panel, {
    backgroundColor: "var(--background-primary)",
    border: "1px solid color-mix(in srgb, var(--interactive-accent) 42%, var(--background-modifier-border))",
    borderRadius: "8px",
    display: "flex",
    flexDirection: "column",
    gap: "7px",
    padding: "8px"
  });

  const contextRow = row(panel);
  setStyles(contextRow, {
    flexWrap: "wrap",
    gap: "6px",
    minWidth: "0"
  });
  const at = contextRow.createDiv({ text: "@" });
  setStyles(at, {
    alignItems: "center",
    border: "1px solid color-mix(in srgb, var(--interactive-accent) 35%, var(--background-modifier-border))",
    borderRadius: "6px",
    color: "var(--text-accent)",
    display: "inline-flex",
    fontSize: "14px",
    fontWeight: "600",
    height: "26px",
    justifyContent: "center",
    width: "26px"
  });
  createContextChip(contextRow, props.contextLabel || "Current", "calc(100% - 34px)");
  for (const path of props.additionalContextPaths) {
    const label = path.split("/").slice(-1)[0]?.replace(/\.md$/i, "") ?? path;
    const relatedChip = createContextChip(contextRow, label, "100%");
    const removeLabel = t("removeContext", { label });
    const remove = relatedChip.createEl("button", { text: "×", attr: { "aria-label": removeLabel } });
    setStyles(remove, {
      background: "transparent",
      border: "0",
      boxShadow: "none",
      color: "var(--text-muted)",
      cursor: "pointer",
      flex: "0 0 auto",
      height: "18px",
      padding: "0",
      width: "18px"
    });
    remove.addEventListener("click", () => props.onRemoveContext(path));
  }
  const input = panel.createEl("textarea", {
    cls: "kf-input",
    attr: { placeholder: t("composerPlaceholder") }
  });
  setStyles(input, {
    backgroundColor: "transparent",
    border: "0",
    borderRadius: "0",
    boxShadow: "none",
    color: "var(--text-normal)",
    fontSize: "13px",
    lineHeight: "1.45",
    minHeight: "48px",
    outline: "none",
    padding: "0",
    resize: "none",
    width: "100%"
  });
  const syncHeight = (): void => {
    if (typeof input.scrollHeight !== "number") return;
    input.style.height = "auto";
    const maxHeight = 160;
    const next = Math.min(Math.max(input.scrollHeight, 48), maxHeight);
    input.style.height = `${next}px`;
    input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
  };
  input.value = props.draft;
  if (props.draft) syncHeight();
  input.addEventListener("input", () => {
    syncHeight();
    props.onDraftChange(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (!props.sending) props.onSubmit(input.value.trim());
  });
  input.addEventListener("focus", () => {
    setStyles(panel, {
      borderColor: "var(--interactive-accent)",
      boxShadow: "0 0 0 2px color-mix(in srgb, var(--interactive-accent) 18%, transparent)"
    });
  });
  input.addEventListener("blur", () => {
    setStyles(panel, {
      borderColor: "color-mix(in srgb, var(--interactive-accent) 42%, var(--background-modifier-border))",
      boxShadow: "none"
    });
  });
  if (props.focusDraft) {
    // Restores focus/cursor after a background re-render (e.g. pipeline
    // progress ticks) tore down and recreated this textarea, so the user
    // doesn't lose their place mid-sentence.
    window.requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus({ preventScroll: true });
      const [start, end] = props.focusSelection ?? [input.value.length, input.value.length];
      input.setSelectionRange(Math.min(start, input.value.length), Math.min(end, input.value.length));
    });
  }
  const footer = row(panel, "kf-composer-footer");
  setStyles(footer, {
    alignItems: "center",
    display: "flex",
    gap: "10px",
    justifyContent: "space-between"
  });
  setStyles(footer.createDiv({ text: props.modelName, cls: "kf-model" }), {
    color: "var(--text-normal)",
    fontSize: "13px",
    fontWeight: "600"
  });
  const sendTools = row(footer);
  setStyles(sendTools, {
    gap: "16px",
    marginLeft: "auto"
  });
  const image = sendTools.createEl("button", {
    attr: {
      "aria-label": t("imageNotSupported"),
      title: t("imageNotSupported"),
      type: "button"
    }
  });
  image.disabled = true;
  setIcon(image, "image");
  setStyles(image, {
    alignItems: "center",
    backgroundColor: "transparent",
    border: "0",
    boxShadow: "none",
    color: "var(--text-muted)",
    cursor: "default",
    display: "inline-flex",
    height: "28px",
    justifyContent: "center",
    opacity: "0.42",
    padding: "0",
    width: "28px"
  });
  const send = sendTools.createEl("button");
  send.setAttribute("aria-label", t("send"));
  setStyles(send, {
    alignItems: "center",
    backgroundColor: "transparent",
    border: "0",
    borderRadius: "6px",
    color: "var(--text-accent)",
    cursor: "pointer",
    display: "inline-flex",
    justifyContent: "center",
    lineHeight: "1",
    height: "28px",
    padding: "4px",
    width: "28px"
  });
  const sendIcon = send.createSpan();
  setIcon(sendIcon, "send-horizontal");
  setStyles(sendIcon, { display: "inline-flex" });
  send.disabled = props.sending;
  if (props.sending) setStyles(send, { cursor: "default", opacity: "0.55" });
  send.addEventListener("click", () => {
    if (!props.sending) props.onSubmit(input.value.trim());
  });
}

function formatTokenCount(value: number): string {
  if (value < 1000) return `${value} tokens`;
  const rounded = value >= 10000 ? Math.round(value / 1000) : Math.round(value / 100) / 10;
  return `${rounded}k tokens`;
}

function createContextChip(parent: HTMLElement, label: string, maxWidth: string): HTMLDivElement {
  const chip = setStyles(parent.createDiv({ cls: "kf-context-chip" }), {
    alignItems: "center",
    alignSelf: "flex-start",
    border: "1px solid var(--background-modifier-border)",
    borderRadius: "7px",
    boxSizing: "border-box",
    color: "var(--text-normal)",
    display: "inline-flex",
    fontSize: "12px",
    fontWeight: "500",
    gap: "6px",
    maxWidth,
    minWidth: "0",
    padding: "4px 8px"
  });
  setStyles(chip.createSpan({ text: label, attr: { title: label } }), {
    display: "block",
    minWidth: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap"
  });
  return chip;
}
