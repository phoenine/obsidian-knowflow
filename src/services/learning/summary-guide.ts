import type { SummaryGuideEntry } from "../../types";
import { prepareArticleForAi } from "../clipping/managed-content";
import { protectedLineIndices, protectedRanges } from "../clipping/protected-markdown";
import { normalizeQuote } from "./source-quote";

const GUIDE_TITLE = "**章节导读**";
const GUIDE_LINE = /^- \[\[#([^|[\]]+)\|([^|[\]]+)\]\]\u3000(.+)$/;
const ATX_HEADING = /^ {0,3}#{1,6}[ \t]+(.+)$/;

export function summaryHeadingKey(heading: string): string {
  return normalizeQuote(heading).replace(/\s+/g, "").toLowerCase();
}

export function getSummaryHeadings(markdown: string): string[] {
  const lines = prepareArticleForAi(markdown).split("\n");
  const protectedLines = protectedLineIndices(protectedRanges(lines));
  const headings = new Map<string, string | null>();
  for (const [index, line] of lines.entries()) {
    if (protectedLines.has(index)) continue;
    const atx = ATX_HEADING.exec(line);
    const heading = atx && normalizeQuote(atx[1].replace(/[ \t]+#+[ \t]*$/, ""));
    if (!heading || /[#|^[\]<>]|%%/.test(heading)) continue;
    const key = summaryHeadingKey(heading);
    headings.set(key, headings.has(key) ? null : heading);
  }
  return [...headings.values()].filter((heading): heading is string => heading !== null);
}

export function formatSummaryGuide(guide: readonly SummaryGuideEntry[]): string {
  return guide.length ? [GUIDE_TITLE, "", ...guide.map(({ heading, label, detail }) =>
    `- [[#${heading}|${label}]]\u3000${detail}`
  )].join("\n") : "";
}

export function splitSummaryGuide(markdown: string): { summary: string; guide?: SummaryGuideEntry[] } {
  const lines = markdown.split("\n");
  const heading = lines.lastIndexOf(GUIDE_TITLE);
  if (heading < 1 || protectedLineIndices(protectedRanges(lines)).has(heading)) return { summary: markdown };
  const rows = lines.slice(heading + 1).filter((line) => line.trim());
  const guide: SummaryGuideEntry[] = [];
  for (const row of rows) {
    const match = GUIDE_LINE.exec(row);
    if (!match) return { summary: markdown };
    guide.push({ heading: match[1], label: match[2], detail: match[3] });
  }
  return guide.length ? { summary: lines.slice(0, heading).join("\n").trimEnd(), guide } : { summary: markdown };
}

export function validateSummaryGuide(markdown: string, guide: SummaryGuideEntry[]): SummaryGuideEntry[] {
  const headings = new Set(getSummaryHeadings(markdown));
  return guide.filter(({ heading }) => headings.has(heading));
}
