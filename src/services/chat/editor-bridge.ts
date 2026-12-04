import { MarkdownView } from "obsidian";
import type { App } from "obsidian";
import type { NoteEditTarget } from "../core/note-edits";

export function noteSelection(app: App, path: string): NoteEditTarget | undefined {
  const active = app.workspace?.getActiveViewOfType?.(MarkdownView);
  const candidates = active?.file?.path === path
    ? [active]
    : (app.workspace?.getLeavesOfType?.("markdown") ?? []).map(({ view }) => view)
        .filter((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === path);
  const selected = candidates.filter(({ editor }) => editor?.somethingSelected());
  if (selected.length !== 1) return;
  const { editor } = selected[0];
  if (editor.listSelections().length !== 1) return;
  const text = editor.getSelection();
  if (text.trim()) return { start: editor.posToOffset(editor.getCursor("from")), text };
}

export function insertBelowCursor(app: App, expectedPath: string | null, markdown: string): boolean {
  const activeView = app.workspace.getActiveViewOfType(MarkdownView);
  const view = activeView && (!expectedPath || activeView.file?.path === expectedPath)
    ? activeView
    : app.workspace
      .getLeavesOfType("markdown")
      .map((leaf) => leaf.view)
      .find((candidate) =>
        candidate.getViewType() === "markdown"
        && (!expectedPath || (candidate as MarkdownView).file?.path === expectedPath)
      ) as MarkdownView | undefined;
  if (!view || !markdown.trim()) return false;

  const editor = view.editor;
  const cursor = editor.getCursor("head");
  const insertAt = { line: cursor.line, ch: editor.getLine(cursor.line).length };
  const value = `\n${markdown.trim()}`;
  editor.replaceRange(value, insertAt);
  const insertedLines = value.split("\n");
  editor.setCursor({
    line: insertAt.line + insertedLines.length - 1,
    ch: insertedLines.at(-1)?.length ?? 0
  });
  editor.focus();
  return true;
}
