import { setIcon } from "obsidian";
import type { KnowledgePoint, KnowledgePointGroup, KnowledgePointStatus } from "../types";
import { t } from "../i18n";
import { renderAnimatedStatus, setStyles } from "./dom";

interface KnowledgePointsOverviewProps {
  articleTitle: string;
  groups: KnowledgePointGroup[];
  statuses: Record<string, KnowledgePointStatus>;
  selectedPointId: string | null;
  expandedGroup?: string | null;
  loading: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onSelectPoint: (pointId: string) => void;
  onToggleGroup?: (groupTitle: string | null) => void;
  onOpenEvidence: (point: KnowledgePoint) => void;
  onGenerateQuiz: (point: KnowledgePoint) => void;
  renderMarkdown: (parent: HTMLElement, markdown: string) => void;
}

const COLORS = {
  text: "var(--text-normal)",
  body: "var(--text-normal)",
  secondary: "var(--text-muted)",
  muted: "var(--text-muted)",
  accent: "var(--kf-brand-accent)",
  onAccent: "var(--kf-brand-on-accent)",
  marker: "var(--kf-brand-marker)",
  border: "var(--kf-brand-border)",
  surface: "var(--background-primary)",
  pageSurface: "var(--kf-brand-surface)",
  selectedTint: "var(--kf-brand-tint)"
};

const FONT = "var(--font-interface)";

export function renderKnowledgePointsOverview(root: HTMLElement, props: KnowledgePointsOverviewProps): void {
  const content = knowledgeShell(root, props);
  const points = props.groups.flatMap((group) => group.points);
  let selectedPoint = points.find((point) => point.id === props.selectedPointId) ?? points[0] ?? null;
  let expandedGroup: string | null = props.expandedGroup ?? null;

  const renderContent = (): void => {
    content.empty();
    setStyles(content.createDiv({ text: props.articleTitle }), {
      color: COLORS.text,
      fontSize: "15px",
      fontWeight: "650",
      lineHeight: "21px",
      overflowWrap: "anywhere"
    });
    setStyles(content.createDiv({ text: t("pointCount", { count: points.length }) }), {
      color: COLORS.accent,
      fontSize: "13px",
      fontWeight: "500",
      lineHeight: "18px",
      marginTop: "7px"
    });
    divider(content, "24px -7px 17px");

    if (props.loading) {
      renderAnimatedStatus(content, t("extractingPoints"), { centered: true });
      return;
    }
    if (points.length === 0) {
      state(content, t("noPointsYet"));
      const generate = content.createEl("button", { text: t("generatePoints") });
      setStyles(generate, {
        alignSelf: "center",
        background: COLORS.accent,
        border: "0",
        borderRadius: "8px",
        color: COLORS.onAccent,
        cursor: "pointer",
        fontFamily: FONT,
        fontSize: "14px",
        fontWeight: "650",
        minHeight: "36px",
        padding: "0 18px"
      });
      generate.addEventListener("click", props.onRefresh);
      return;
    }

    const tree = content.createDiv();
    setStyles(tree, { display: "flex", flexDirection: "column", gap: "14px" });
    const handles: Array<{ title: string; collapse: () => void }> = [];
    for (const [index, group] of props.groups.entries()) {
      const handle = renderGroup(
        tree,
        group,
        index + 1,
        selectedPoint?.id ?? "",
        props.statuses,
        expandedGroup === group.title,
        (expanded) => {
          if (expanded) {
            expandedGroup = group.title;
            // Accordion: opening one group closes every other group.
            for (const other of handles) if (other.title !== group.title) other.collapse();
          } else if (expandedGroup === group.title) {
            expandedGroup = null;
          }
          props.onToggleGroup?.(expandedGroup);
        },
        (point) => {
          if (selectedPoint?.id === point.id) return;
          selectedPoint = point;
          props.onSelectPoint(point.id);
          renderContent();
        }
      );
      handles.push(handle);
    }

    divider(content, "20px -24px 0");
    if (selectedPoint) renderPointDetails(content, selectedPoint, points, props);
  };

  renderContent();
}

function knowledgeShell(root: HTMLElement, props: KnowledgePointsOverviewProps): HTMLElement {
  setStyles(root, {
    backgroundColor: COLORS.pageSurface,
    color: COLORS.text,
    display: "flex",
    flexDirection: "column",
    fontFamily: FONT,
    height: "100%",
    overflow: "hidden"
  });
  const header = root.createDiv({ cls: "kf-knowledge-header" });
  setStyles(header, {
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderBottom: `1px solid ${COLORS.border}`,
    display: "flex",
    flex: "0 0 63px",
    padding: "0 24px"
  });
  const back = bareIconButton(header, t("back"), "arrow-left", props.onBack, 18);
  setStyles(back, { color: COLORS.text, marginRight: "14px" });
  setStyles(header.createDiv({ text: t("knowledgePoints") }), {
    color: COLORS.text,
    fontSize: "15px",
    fontWeight: "650",
    lineHeight: "20px"
  });
  const hasPoints = props.groups.some((group) => group.points.length > 0);
  if (hasPoints) {
    const update = bareIconButton(header, t("updatePoints"), "refresh-cw", () => {
      if (!props.loading) props.onRefresh();
    }, 16);
    update.removeAttribute("title");
    setStyles(update, {
      color: COLORS.accent,
      marginLeft: "auto",
      opacity: props.loading ? "0.72" : "1"
    });
    if (props.loading) {
      update.disabled = true;
      const icon = update.querySelector("svg");
      if (icon) {
        icon.setCssStyles({ transformBox: "fill-box", transformOrigin: "center" });
        icon.animate(
          [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
          { duration: 900, iterations: Infinity }
        );
      }
    }
  }

  return setStyles(root.createDiv({ cls: "kf-content kf-knowledge-content" }), {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    overflowY: "auto",
    padding: "20px 24px 24px"
  });
}

function renderGroup(
  parent: HTMLElement,
  group: KnowledgePointGroup,
  order: number,
  selectedId: string,
  statuses: Record<string, KnowledgePointStatus>,
  expanded: boolean,
  onToggle: (expanded: boolean) => void,
  onSelect: (point: KnowledgePoint) => void
): { title: string; collapse: () => void } {
  const groupEl = parent.createDiv();
  const heading = groupEl.createDiv();
  setStyles(heading, {
    alignItems: "center",
    display: "grid",
    gap: "13px",
    gridTemplateColumns: "20px minmax(0, 1fr)"
  });
  const rows = groupEl.createDiv();
  setStyles(rows, {
    borderLeft: `1px solid ${COLORS.marker}`,
    display: expanded ? "block" : "none",
    marginLeft: "9px",
    padding: "8px 0 0 23px"
  });
  let toggle: HTMLButtonElement;
  const setExpanded = (next: boolean): void => {
    expanded = next;
    rows.setCssStyles({ display: next ? "block" : "none" });
    setIcon(toggle, next ? "chevron-down" : "chevron-right");
    toggle.setAttribute("aria-label", `${next ? t("collapse") : t("expand")} ${group.title}`);
  };
  const toggleExpanded = (): void => {
    const next = !expanded;
    setExpanded(next);
    onToggle(next);
  };
  toggle = bareIconButton(
    heading,
    `${expanded ? t("collapse") : t("expand")} ${group.title}`,
    expanded ? "chevron-down" : "chevron-right",
    toggleExpanded,
    11
  );
  toggle.className = "kf-icon-button kf-knowledge-group-toggle";
  const title = heading.createDiv({ text: `${order}. ${group.title}`, cls: "kf-knowledge-group-title" });
  setStyles(title, {
    color: COLORS.text,
    cursor: "pointer",
    fontSize: "14px",
    fontWeight: "650",
    lineHeight: "19px",
    overflowWrap: "anywhere"
  });
  // The whole group title toggles too, not just the chevron button.
  title.addEventListener("click", toggleExpanded);

  for (const point of group.points) {
    const selected = point.id === selectedId;
    const item = rows.createEl("button", {
      cls: selected ? "kf-knowledge-point-item is-selected" : "kf-knowledge-point-item",
      attr: { title: t("selectPoint", { title: point.title }) }
    });
    const branch = item.createSpan();
    setStyles(branch, {
      backgroundColor: COLORS.marker,
      height: "1px",
      left: "-24px",
      position: "absolute",
      top: "18px",
      width: "23px"
    });
    const marker = pointMarker(selected, statuses[point.id]);
    setStyles(marker, { marginTop: "4px" });
    item.appendChild(marker);
    setStyles(item.createSpan({ text: point.title }), {
      minWidth: "0",
      overflowWrap: "anywhere",
      whiteSpace: "normal"
    });
    item.addEventListener("click", () => onSelect(point));
  }
  return { title: group.title, collapse: () => setExpanded(false) };
}

function renderPointDetails(
  parent: HTMLElement,
  point: KnowledgePoint,
  points: KnowledgePoint[],
  props: KnowledgePointsOverviewProps
): void {
  const details = parent.createDiv();
  setStyles(details, { paddingTop: "20px" });

  const card = detailCard(details);
  setStyles(card.createDiv({ text: point.title }), {
    color: COLORS.text,
    fontSize: "14px",
    fontWeight: "700",
    lineHeight: "22px",
    overflowWrap: "anywhere",
    whiteSpace: "normal"
  });

  const meta = card.createDiv();
  setStyles(meta, {
    alignItems: "center",
    display: "flex",
    fontSize: "12px",
    justifyContent: "space-between",
    lineHeight: "17px",
    marginTop: "8px"
  });
  const type = meta.createSpan({ text: point.type });
  styleMetaTag(type, COLORS.accent, `color-mix(in srgb, ${COLORS.accent} 42%, var(--background-modifier-border))`);
  const status = meta.createSpan({ text: statusLabel(props.statuses[point.id]) });
  styleMetaTag(status, COLORS.muted, "var(--background-modifier-border)");

  divider(card, "12px 0");
  paragraph(card, point.explanation);

  divider(card, "16px 0");
  const evidenceGroup = card.createDiv({ cls: "kf-evidence-group" });
  const evidenceHeader = evidenceGroup.createDiv({ cls: "kf-evidence-header" });
  sectionTitle(evidenceHeader, t("evidence"));
  const jumpHint = evidenceHeader.createEl("button", {
    cls: "kf-evidence-jump-hint",
    attr: { type: "button", title: t("openEvidence") }
  });
  const jumpIcon = jumpHint.createSpan();
  setIcon(jumpIcon, "arrow-up-right");
  setStyles(jumpIcon, { display: "inline-flex", height: "12px", width: "12px" });
  const jumpSvg = jumpIcon.querySelector("svg");
  if (jumpSvg) Object.assign(jumpSvg.style, { height: "12px", width: "12px" });
  jumpHint.createSpan({ text: t("jumpToSource") });
  jumpHint.addEventListener("click", () => props.onOpenEvidence(point));

  const excerpt = evidenceGroup.createDiv({
    cls: "kf-evidence-link",
    attr: { role: "link", tabindex: "0", title: t("openEvidence") }
  });
  excerpt.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const control = (event.target as Element | null)?.closest?.("a, button, input, select, textarea, summary, [role=link], [role=button]");
    if (control && control !== excerpt) return;
    const selection = excerpt.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(excerpt)) return;
    props.onOpenEvidence(point);
  });
  excerpt.addEventListener("keydown", (event) => {
    if (event.target !== excerpt || event.key !== "Enter" || event.repeat) return;
    event.preventDefault();
    props.onOpenEvidence(point);
  });
  // The excerpt is verbatim note text, so it keeps Markdown (bold, links, lists).
  props.renderMarkdown(excerpt, point.evidence.excerpt);

  divider(card, "16px 0");
  sectionTitle(card, t("checkQuestion"));
  paragraph(card, point.question, { marginTop: "10px" });

  if (point.relations.dependsOn.length > 0 || point.relations.extends.length > 0) {
    divider(card, "16px 0 12px");
    const relations = card.createDiv();
    setStyles(relations, {
      display: "grid",
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      minHeight: "30px"
    });
    relation(relations, "link-2", t("dependsOn"), point.relations.dependsOn, points, false);
    relation(relations, "git-branch", t("extendsPoint"), point.relations.extends, points, true);
  }

  const generate = card.createEl("button", { cls: "kf-button kf-quiz-point-button" });
  const icon = generate.createSpan();
  setIcon(icon, "file-text");
  setStyles(icon, { display: "inline-flex", height: "19px", width: "19px" });
  generate.createSpan({ text: t("quizForPoint") });
  generate.addEventListener("click", () => props.onGenerateQuiz(point));
}

function detailCard(parent: HTMLElement): HTMLElement {
  return parent.createDiv({ cls: "kf-card kf-knowledge-detail-card" });
}

function styleMetaTag(tag: HTMLElement, color: string, borderColor: string): void {
  setStyles(tag, {
    border: `1px solid ${borderColor}`,
    borderRadius: "999px",
    color,
    fontWeight: "600",
    padding: "2px 8px",
    whiteSpace: "nowrap"
  });
}

function relation(parent: HTMLElement, iconName: string, label: string, ids: string[], points: KnowledgePoint[], separated: boolean): void {
  const item = parent.createDiv();
  setStyles(item, {
    alignItems: "flex-start",
    borderLeft: separated ? `1px solid ${COLORS.border}` : "0",
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "16px minmax(0, 1fr)",
    padding: separated ? "1px 0 1px 20px" : "1px 12px 1px 0"
  });
  const icon = item.createSpan();
  setIcon(icon, iconName);
  setStyles(icon, { color: COLORS.accent, display: "inline-flex", height: "16px", marginTop: "1px", width: "16px" });
  const text = item.createDiv();
  const titles = ids.map((id) => points.find((point) => point.id === id)?.title ?? id);
  setStyles(text.createSpan({ text: label }), { color: COLORS.text, fontSize: "12px", fontWeight: "700" });
  setStyles(text.createSpan({ text: titles.length > 0 ? titles.join("、") : t("none") }), {
    color: COLORS.muted,
    fontSize: "11px",
    lineHeight: "16px",
    overflowWrap: "anywhere",
    whiteSpace: "normal"
  });
}

function pointMarker(selected: boolean, status: KnowledgePointStatus | undefined): HTMLSpanElement {
  const marker = createSpan();
  setStyles(marker, {
    alignItems: "center",
    backgroundColor: COLORS.surface,
    border: `${selected ? "1.5px" : "1px"} solid ${selected ? COLORS.marker : statusColor(status)}`,
    borderRadius: "50%",
    display: "inline-flex",
    flex: "0 0 auto",
    height: "12px",
    justifyContent: "center",
    width: "12px"
  });
  if (selected) {
    setStyles(marker.createSpan(), {
      backgroundColor: COLORS.marker,
      borderRadius: "50%",
      height: "6px",
      width: "6px"
    });
  }
  return marker;
}

function bareIconButton(parent: HTMLElement, label: string, icon: string, onClick: () => void, size: number): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "kf-icon-button kf-bare-icon-button",
    attr: { "aria-label": label }
  });
  setIcon(button, icon);
  const svg = button.querySelector("svg");
  if (svg) Object.assign(svg.style, { height: `${size}px`, width: `${size}px` });
  button.addEventListener("click", onClick);
  return button;
}

function sectionTitle(parent: HTMLElement, value: string): void {
  setStyles(parent.createDiv({ text: value }), {
    color: COLORS.accent,
    fontSize: "13px",
    lineHeight: "18px"
  });
}

function paragraph(parent: HTMLElement, value: string, extra: Partial<CSSStyleDeclaration> = {}): void {
  setStyles(parent.createDiv({ text: value }), {
    color: COLORS.body,
    fontSize: "13px",
    lineHeight: "21px",
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    ...extra
  });
}

function statusLabel(status: KnowledgePointStatus | undefined): string {
  if (status === "mastered") return t("mastered");
  if (status === "review") return t("needsReview");
  return t("untested");
}

function statusColor(status: KnowledgePointStatus | undefined): string {
  if (status === "mastered") return COLORS.marker;
  if (status === "review") return "var(--kf-brand-review)";
  return "var(--text-faint)";
}

function divider(parent: HTMLElement, margin: string): void {
  setStyles(parent.createDiv(), {
    backgroundColor: COLORS.border,
    flex: "0 0 1px",
    height: "1px",
    margin
  });
}

function state(parent: HTMLElement, value: string): void {
  setStyles(parent.createDiv({ text: value }), {
    color: COLORS.muted,
    fontSize: "13px",
    lineHeight: "20px",
    padding: "32px 0 18px",
    textAlign: "center"
  });
}
