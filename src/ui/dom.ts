import { setIcon } from "obsidian";

export function section(parent: HTMLElement, className: string): HTMLElement {
  return parent.createDiv({ cls: `kf-card ${className}` });
}

export function row(parent: HTMLElement, className = ""): HTMLElement {
  return setStyles(parent.createDiv({ cls: `kf-row ${className}`.trim() }), {
    alignItems: "center",
    display: "flex",
    gap: "10px"
  });
}

export function iconSpan(parent: HTMLElement, icon: string): HTMLSpanElement {
  const span = parent.createSpan();
  setIcon(span, icon);
  return setStyles(span, {
    color: "var(--interactive-accent)",
    display: "inline-flex",
    flex: "0 0 auto"
  });
}

/**
 * The "icon + card title (+ optional trailing pill/button/status)" header
 * pattern repeated across every card in clipping-view.ts, article-detail-view.ts,
 * task-overview-view.ts and sidebar-view.ts. Pass `trailing` to render a
 * pill, button or status element on the right side of the header row.
 */
export function cardHeader(
  parent: HTMLElement,
  icon: string,
  title: string,
  trailing?: (header: HTMLElement) => void
): HTMLElement {
  const header = row(parent);
  if (trailing) {
    setStyles(header, { justifyContent: "space-between" });
    const titleRow = row(header);
    setStyles(titleRow, { gap: "8px", minWidth: "0" });
    iconSpan(titleRow, icon);
    text(titleRow, title, "kf-card-title");
    trailing(header);
  } else {
    setStyles(header, { gap: "8px" });
    iconSpan(header, icon);
    text(header, title, "kf-card-title");
  }
  return header;
}

export function text(parent: HTMLElement, content: string, className = ""): HTMLElement {
  const el = parent.createDiv({ text: content, cls: className });
  if (className.includes("kf-brand-title")) {
    return setStyles(el, {
      color: "var(--text-normal)",
      fontSize: "18px",
      fontWeight: "700",
      lineHeight: "1.1"
    });
  }
  if (className.includes("kf-card-title")) {
    return setStyles(el, {
      color: "var(--text-normal)",
      flex: "1",
      fontSize: "15px",
      fontWeight: "650",
      lineHeight: "1.35"
    });
  }
  if (className.includes("kf-muted") || className.includes("kf-step")) {
    return setStyles(el, {
      color: "var(--text-muted)",
      fontSize: "13px",
      fontWeight: "450",
      lineHeight: "1.45"
    });
  }
  if (className.includes("kf-token-estimate")) {
    return setStyles(el, {
      color: "var(--text-muted)",
      fontSize: "12px",
      fontWeight: "500",
      lineHeight: "1.35"
    });
  }
  if (className.includes("kf-pill")) {
    return setStyles(el, {
      color: "var(--text-accent)",
      fontSize: "12px",
      fontWeight: "600"
    });
  }
  if (className.includes("kf-question-text")) {
    return setStyles(el, {
      color: "var(--text-normal)",
      fontSize: "13px",
      fontWeight: "500",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap"
    });
  }
  if (className.includes("kf-answer-paragraph")) {
    return setStyles(el, {
      color: "var(--text-normal)",
      fontSize: "13px",
      fontWeight: "450",
      lineHeight: "1.6",
      whiteSpace: "pre-wrap"
    });
  }
  if (className.includes("kf-progress-value")) {
    return setStyles(el, {
      color: "var(--text-accent)",
      fontWeight: "600"
    });
  }
  if (className.includes("kf-progress-label")) {
    return setStyles(el, {
      color: "var(--text-normal)",
      fontWeight: "600"
    });
  }
  return el;
}

export function iconButton(parent: HTMLElement, label: string, icon: string, onClick: () => void): HTMLButtonElement {
  const button = parent.createEl("button", { cls: "kf-icon-button", attr: { "aria-label": label } });
  setIcon(button, icon);
  button.addEventListener("click", onClick);
  return button;
}

export function button(parent: HTMLElement, label: string, onClick: () => void, primary = false): HTMLButtonElement {
  const el = parent.createEl("button", { text: label, cls: primary ? "kf-button kf-button-primary" : "kf-button" });
  el.addEventListener("click", onClick);
  return el;
}

export function metric(parent: HTMLElement, label: string, value: string, onClick?: () => void, accent = false): HTMLElement {
  const el = parent.createDiv({ cls: onClick ? "kf-metric kf-metric-interactive" : "kf-metric" });
  if (onClick) bindButtonAction(el, onClick);
  el.createDiv({ text: label, cls: "kf-metric-label" });
  el.createDiv({ text: value, cls: accent ? "kf-metric-value is-accent" : "kf-metric-value" });
  return el;
}

export function applyMetricsLayout(el: HTMLElement): void {
  setStyles(el, {
    alignItems: "stretch",
    display: "grid",
    gap: "6px",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))"
  });
}

export function applyActionLayout(el: HTMLElement): void {
  setStyles(el, {
    alignItems: "center",
    display: "flex",
    gap: "10px"
  });
}

export function setStyles<T extends HTMLElement>(el: T, styles: Partial<CSSStyleDeclaration>): T {
  Object.assign(el.style, styles);
  return el;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatCompactTime(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  ) {
    return time;
  }
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

export function renderAnimatedStatus(
  parent: HTMLElement,
  label: string,
  options: { clearParent?: boolean; centered?: boolean } = {}
): void {
  const cleanLabel = label.replace(/[.…]+$/, "");
  let line = parent.querySelector?.<HTMLElement>(":scope > .kf-status-line") ?? null;
  if (!line) {
    if (options.clearParent) {
      if (typeof parent.replaceChildren === "function") parent.replaceChildren();
      else parent.empty?.();
    }
    line = parent.createDiv({ cls: "kf-status-line" });
    setStyles(line, {
      alignItems: options.centered ? "center" : "flex-start",
      color: "var(--text-muted)",
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      padding: options.centered ? "24px 0" : ""
    });
    const words = line.createDiv();
    setStyles(words, { alignItems: "center", display: "flex", justifyContent: options.centered ? "center" : "flex-start" });
    words.createSpan({ cls: "kf-status-label" });
    const dots = words.createSpan();
    setStyles(dots, { display: "inline-flex", marginLeft: "1px" });
    for (let index = 0; index < 3; index += 1) {
      const dot = dots.createSpan({ text: "." });
      setStyles(dot, { display: "inline-block", fontWeight: "600" });
      dot.animate?.(
        [
          { opacity: 0.15, transform: "translateY(0px)" },
          { opacity: 1, transform: "translateY(-2px)" },
          { opacity: 0.15, transform: "translateY(0px)" }
        ],
        { duration: 1000, delay: index * 160, iterations: Infinity, easing: "ease-in-out" }
      );
    }
    const track = line.createDiv();
    setStyles(track, {
      background: "var(--background-modifier-border)",
      borderRadius: "999px",
      height: "2px",
      overflow: "hidden",
      width: "88px"
    });
    const glow = track.createDiv();
    setStyles(glow, {
      background: "var(--interactive-accent)",
      borderRadius: "999px",
      height: "100%",
      width: "42%"
    });
    glow.animate?.(
      [{ transform: "translateX(-130%)" }, { transform: "translateX(280%)" }],
      { duration: 1400, iterations: Infinity, easing: "ease-in-out" }
    );
  }
  const labelEl = line.querySelector?.(".kf-status-label");
  if (labelEl) labelEl.textContent = cleanLabel;
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

export function bindButtonAction(element: HTMLElement, onClick: () => void): void {
  element.setAttribute("role", "button");
  element.tabIndex = 0;
  element.addEventListener("click", onClick);
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) element.click();
  });
}

const PRESS_CONTROL = 'button, [role="button"], [role="switch"], summary, .clickable-icon, .modal-close-button, .kf-pressable';
const PRESS_DISABLED = ':disabled, [aria-disabled="true"], .is-disabled';

export function enableButtonFeedback(root: HTMLElement): void {
  root.classList.add("kf-press-scope");
  root.addEventListener("click", playButtonFeedback, true);
}

export function disableButtonFeedback(root: HTMLElement): void {
  root.removeEventListener("click", playButtonFeedback, true);
  root.classList.remove("kf-press-scope");
}

function playButtonFeedback(this: HTMLElement, event: MouseEvent): void {
  const target = event.target as Element | null;
  const control = target?.closest?.<HTMLElement>(PRESS_CONTROL);
  if (!control || !this.contains(control) || control.closest(PRESS_DISABLED) || typeof control.animate !== "function") return;

  const reducedMotion = control.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pressed: Keyframe = { filter: "brightness(0.86) opacity(0.8)" };
  const rest: Keyframe = { filter: "brightness(1) opacity(1)" };
  if (!reducedMotion) {
    pressed.scale = "0.96";
    rest.scale = "1";
  }
  control.animate([pressed, { ...pressed, offset: 0.24 }, rest], { duration: 180, easing: "ease-out" });
}
