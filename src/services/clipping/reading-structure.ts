import { protectedLineIndices, protectedRanges } from "./protected-markdown";

const TABLE_DIVIDER = /^\|\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|$/;

/** Fix a malformed separator when the header and all surviving rows agree on their width. */
export function repairTableDividers(content: string): string {
  const lines = content.split("\n");
  const protectedLines = protectedLineIndices(protectedRanges(lines));
  for (let index = 1; index < lines.length - 1; index += 1) {
    if (protectedLines.has(index) || protectedLines.has(index - 1) || !TABLE_DIVIDER.test(lines[index].trim())) continue;
    const header = tableCells(lines[index - 1]);
    const divider = tableCells(lines[index]);
    if (header.length < 2 || header.length === divider.length) continue;

    let next = index + 1;
    while (next < lines.length && !protectedLines.has(next) && tableCells(lines[next]).length === header.length) next += 1;
    if (next === index + 1 || tableCells(lines[next] ?? "").length) continue;
    lines[index] = tableRow(header.map((_, column) => divider[column] ?? "---"));
  }
  return lines.join("\n");
}

/**
 * Obsidian shows the numbers written in the source. The clipper's artifact is a list whose items are
 * all literally `1.`; only that run is renumbered. Distinct numbers (`2020. 2024.`), mixed runs
 * (`1. 1. 2.`) and zero-padded markers (`01. 02.`) are left exactly as written.
 */
export function renumberOrderedLists(lines: string[], isProtected: (index: number) => boolean): string[] {
  const result = lines.slice();
  const open = new Map<number, Array<{ index: number; marker: string }>>();
  const flush = (indent: number): void => {
    const items = open.get(indent);
    if (!items) return;
    if (items.length > 1 && items.every((item) => item.marker === "1")) {
      items.forEach((item, position) => {
        result[item.index] = result[item.index].replace(/^(\s*)\d+\.\s+/, `$1${position + 1}. `);
      });
    }
    open.delete(indent);
  };
  const flushAll = (): void => {
    for (const indent of [...open.keys()]) flush(indent);
  };

  lines.forEach((line, index) => {
    if (isProtected(index)) {
      // A block-level protected line (fence, math, comment, quote, table) ends the list run;
      // an indented continuation inside a list item does not.
      if (!/^\s/.test(line)) flushAll();
      return;
    }
    const item = /^(\s*)(\d+)\.\s+/.exec(line);
    if (item) {
      const indent = item[1].length;
      for (const key of [...open.keys()]) if (key > indent) flush(key);
      const items = open.get(indent) ?? [];
      items.push({ index, marker: item[2] });
      open.set(indent, items);
      return;
    }
    const bullet = /^(\s*)[-*+]\s+/.exec(line);
    if (bullet) {
      const indent = bullet[1].length;
      for (const key of [...open.keys()]) if (key >= indent) flush(key);
      return;
    }
    if (!line.trim() || /^\s/.test(line)) return;
    flushAll();
  });
  flushAll();
  return result;
}

function tableCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
  const body = trimmed.slice(1, -1);
  const cells: string[] = [];
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== "|" || body[index - 1] === "\\") continue;
    cells.push(body.slice(start, index).trim());
    start = index + 1;
  }
  cells.push(body.slice(start).trim());
  return cells;
}

function tableRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}
