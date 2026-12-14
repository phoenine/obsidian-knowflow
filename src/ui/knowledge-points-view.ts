import { setIcon } from "obsidian";
import type { KnowledgePoint, KnowledgePointGroup, KnowledgePointStatus } from "../types";
import { t } from "../i18n";
import { setStyles } from "./dom";

interface KnowledgePointsOverviewProps {
  articleTitle: string;
  groups: KnowledgePointGroup[];
  statuses: Record<string, KnowledgePointStatus>;
  selectedPointId: string | null;
  loading: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onSelectPoint: (pointId: string) => void;
  onOpenEvidence: (point: KnowledgePoint) => void;
  onGenerateQuiz: (point: KnowledgePoint) => void;
  renderMarkdown: (parent: HTMLElement, markdown: string) => void;
}

const COLORS = {
  text: "#18361D",
  body: "#293B2D",
  secondary: "#39483C",
  muted: "#657166",
  accent: "#2F8731",
  marker: "#58A64E",
  border: "#D9E8D5",
  surface: "#FBFCF8"
};

const FONT = '"Noto Sans SC", "PingFang SC", system-ui, sans-serif';

export function renderKnowledgePointsOverview(root: HTMLElement, props: KnowledgePointsOverviewProps): void {
  const content = knowledgeShell(root, props);
  const points = props.groups.flatMap((group) => group.points);
  let selectedPoint = points.find((point) => point.id === props.selectedPointId) ?? points[0] ?? null;
  let expandedGroup: string | null = null;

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
      color: "#629160",
      fontSize: "13px",
      fontWeight: "500",
      lineHeight: "18px",
      marginTop: "7px"
    });
    divider(content, "24px -7px 17px");

    if (props.loading) {
      state(content, t("extractingPoints"));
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
        color: "#fff",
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
    backgroundColor: COLORS.surface,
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
    borderBottom: `1px solid ${COLORS.border}`,
    display: "flex",
    flex: "0 0 63px",
    padding: "0 24px"
  });
  const back = bareIconButton(header, t("back"), "arrow-left", props.onBack, 18);
  setStyles(back, { color: "#24482A", marginRight: "14px" });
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
    borderLeft: "1px solid #4E9F49",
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
  setStyles(toggle, {
    backgroundColor: COLORS.surface,
    border: "1px solid #C6DEC2",
    borderRadius: "4px",
    color: "#24482A",
    height: "20px",
    width: "20px"
  });
  const title = heading.createDiv({ text: `${order}. ${group.title}` });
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
    const item = rows.createEl("button", { attr: { title: t("selectPoint", { title: point.title }) } });
    setStyles(item, {
      alignItems: "start",
      background: selected ? "linear-gradient(90deg, #EAF4E6 0%, #F3F9F0 100%)" : "transparent",
      border: selected ? "1px solid #84B97A" : "1px solid transparent",
      borderRadius: "7px",
      color: selected ? "#345536" : COLORS.secondary,
      cursor: "pointer",
      display: "grid",
      fontFamily: FONT,
      fontSize: "13px",
      fontWeight: selected ? "500" : "400",
      gap: "10px",
      gridTemplateColumns: "12px minmax(0, 1fr)",
      height: "auto",
      lineHeight: "20px",
      margin: "0 0 5px 0",
      minHeight: "37px",
      overflow: "visible",
      padding: "7px 10px",
      position: "relative",
      textAlign: "left",
      whiteSpace: "normal",
      width: "100%"
    });
    const branch = item.createSpan();
    setStyles(branch, {
      backgroundColor: "#4E9F49",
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
    color: "#204523",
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
  styleMetaTag(type, COLORS.accent, "#B8D9B4");
  const status = meta.createSpan({ text: statusLabel(props.statuses[point.id]) });
  styleMetaTag(status, COLORS.muted, "#D3DDD1");

  divider(card, "12px 0");
  paragraph(card, point.explanation);

  divider(card, "16px 0");
  sectionTitle(card, t("evidence"));

  const excerpt = card.createDiv({ attr: { role: "link", tabindex: "0", title: t("openEvidence") } });
  setStyles(excerpt, {
    borderLeft: "3px solid #E0EEDF",
    cursor: "pointer",
    marginTop: "10px",
    overflowWrap: "anywhere",
    paddingLeft: "12px",
    textDecoration: "underline dashed",
    textDecorationColor: "#B8D9B4",
    textUnderlineOffset: "3px",
    userSelect: "text"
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

  const generate = card.createEl("button");
  styleQuizButton(generate);
  const icon = generate.createSpan();
  setIcon(icon, "file-text");
  setStyles(icon, { display: "inline-flex", height: "19px", width: "19px" });
  generate.createSpan({ text: t("quizForPoint") });
  generate.addEventListener("click", () => props.onGenerateQuiz(point));
}

function detailCard(parent: HTMLElement): HTMLElement {
  return setStyles(parent.createDiv(), {
    backgroundColor: "var(--background-primary)",
    border: "1px solid color-mix(in srgb, var(--interactive-accent) 28%, var(--background-modifier-border))",
    borderRadius: "10px",
    padding: "14px"
  });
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
  setStyles(text.createSpan({ text: label }), { color: "#253F29", fontSize: "12px", fontWeight: "700" });
  setStyles(text.createSpan({ text: titles.length > 0 ? titles.join("、") : t("none") }), {
    color: "#667168",
    fontSize: "11px",
    lineHeight: "16px",
    overflowWrap: "anywhere",
    whiteSpace: "normal"
  });
}

function pointMarker(selected: boolean, status: KnowledgePointStatus | undefined): HTMLSpanElement {
  const marker = document.createElement("span");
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
  const button = parent.createEl("button", { attr: { "aria-label": label } });
  setStyles(button, {
    alignItems: "center",
    background: "transparent",
    border: "0",
    cursor: "pointer",
    display: "inline-flex",
    justifyContent: "center",
    padding: "0"
  });
  setIcon(button, icon);
  const svg = button.querySelector("svg");
  if (svg) Object.assign(svg.style, { height: `${size}px`, width: `${size}px` });
  button.addEventListener("click", onClick);
  return button;
}

function styleQuizButton(button: HTMLButtonElement): void {
  setStyles(button, {
    alignItems: "center",
    background: COLORS.surface,
    border: "1px solid #55A850",
    borderRadius: "4px",
    color: "#4D984B",
    cursor: "pointer",
    display: "flex",
    fontFamily: FONT,
    fontSize: "13px",
    fontWeight: "400",
    gap: "9px",
    height: "40px",
    justifyContent: "center",
    marginTop: "20px",
    padding: "0 14px",
    width: "100%"
  });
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
  if (status === "review") return "#C9823B";
  return "#9BA89A";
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
